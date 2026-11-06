#!/usr/bin/env python3
"""Lossless, repeatable import of pinned Lyra CSVs. Dry-run unless --admit."""
import argparse
import collections
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlparse


def quote(value):
    return "'" + value.replace("'", "''") + "'"


def prepare(directory):
    manifest = json.loads((directory / 'manifest.json').read_text())
    commit = manifest['commit']
    if not re.fullmatch(r'[0-9a-f]{40}', commit):
        raise ValueError('Invalid source commit')
    files = []
    for source in sorted(manifest['files'], key=lambda f: f['path']):
        name = source['name']
        if source['type'] != 'file' or not re.fullmatch(r'[a-z]+_(?:posts_training|comments_enriched(?:_full)?)\.csv', name):
            raise ValueError('Unexpected source path: ' + source['path'])
        raw = (directory / name).read_bytes()
        blob = hashlib.sha1(b'blob ' + str(len(raw)).encode() + b'\0' + raw).hexdigest()
        if blob != source['sha'] or len(raw) != source['size']:
            raise ValueError('Source blob mismatch: ' + name)
        text = raw.decode('utf-8-sig')
        reader = csv.DictReader(io.StringIO(text, newline=''))
        rows = list(reader)
        if not rows or not reader.fieldnames or len(set(reader.fieldnames)) != len(reader.fieldnames):
            raise ValueError('Empty CSV or duplicate columns: ' + name)
        if any(None in row or any(value is None for value in row.values()) or not row.get('post_url') for row in rows):
            raise ValueError('Malformed CSV row: ' + name)
        kind = 'posts' if name.endswith('_posts_training.csv') else 'comments'
        files.append(dict(commit=commit, path=source['path'], company=name.split('_')[0],
                          kind=kind, variant='full' if name.endswith('_full.csv') else 'base',
                          blob=blob, sha256=hashlib.sha256(raw).hexdigest(),
                          headers=reader.fieldnames, rows=rows, original=raw.decode('utf-8')))
    posts = [r for f in files if f['kind'] == 'posts' for r in f['rows']]
    comments = [r for f in files if f['kind'] == 'comments' for r in f['rows']]
    urls = {r['post_url'] for r in posts}
    if len(urls) != len(posts) or any(not r['post_text'].strip() for r in posts):
        raise ValueError('Duplicate post URLs or empty post bodies')
    if any(r['post_url'] not in urls for r in comments):
        raise ValueError('Comment references an absent post')
    summary = dict(commit=commit, files=len(files), posts=len(posts),
                   sourceCommentRows=len(comments),
                   distinctEnrichedComments=len({json.dumps(r,sort_keys=True) for r in comments}),
                   postsByCompany=dict(collections.Counter(f['company'] for f in files if f['kind']=='posts' for _ in f['rows'])))
    return files, summary


def sql_for(files, summary):
    statements = ["BEGIN;", "SET LOCAL standard_conforming_strings = on;",
                  "SELECT pg_advisory_xact_lock(hashtext('lyra-import-v1'));",
                  Path(__file__).with_name('schema.sql').read_text(),
                  "INSERT INTO lyra_import.imports(commit_sha,repository) VALUES (" +
                  quote(summary['commit']) + ", 'https://github.com/f1shyfang/lyra_hackathon') ON CONFLICT DO NOTHING;"]
    for f in files:
        c, p = quote(f['commit']), quote(f['path'])
        statements.append("INSERT INTO lyra_import.files VALUES (" + ','.join([
            c,p,quote(f['company']),quote(f['kind']),quote(f['variant']),quote(f['blob']),
            quote(f['sha256']),quote(json.dumps(f['headers']))+'::jsonb',str(len(f['rows'])),quote(f['original'])
        ]) + ') ON CONFLICT DO NOTHING;')
        # Refuse to reuse a changed source instead of overwriting its provenance.
        statements.append("DO $verify$ BEGIN IF NOT EXISTS (SELECT 1 FROM lyra_import.files WHERE commit_sha="+c+
                          " AND path="+p+" AND sha256="+quote(f['sha256'])+
                          " AND original_csv="+quote(f['original'])+" AND row_count="+str(len(f['rows']))+
                          ") THEN RAISE EXCEPTION 'Source conflict'; END IF; END $verify$;")
        for offset in range(0,len(f['rows']),200):
            values = ','.join('('+c+','+p+','+str(n+1)+','+quote(json.dumps(row,ensure_ascii=False))+'::jsonb)'
                              for n,row in enumerate(f['rows'][offset:offset+200],start=offset))
            statements.append('INSERT INTO lyra_import.source_rows VALUES '+values+' ON CONFLICT DO NOTHING;')
        expected = quote(json.dumps(f['rows'],ensure_ascii=False))+'::jsonb'
        statements.append("DO $verify$ BEGIN IF (SELECT jsonb_agg(data ORDER BY row_number) FROM lyra_import.source_rows WHERE commit_sha="+
                          c+" AND path="+p+") IS DISTINCT FROM "+expected+
                          " THEN RAISE EXCEPTION 'Stored rows differ from source'; END IF; END $verify$;")
    commit = quote(summary['commit'])
    statements.append("DO $verify$ BEGIN IF (SELECT count(*) FROM lyra_import.posts WHERE commit_sha="+commit+") <> "+str(summary['posts'])+
                      " OR (SELECT count(*) FROM lyra_import.comments WHERE commit_sha="+commit+") <> "+str(summary['distinctEnrichedComments'])+
                      " THEN RAISE EXCEPTION 'Imported counts differ from source'; END IF; END $verify$;")
    statements.append('COMMIT;')
    return '\n'.join(statements)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir',type=Path,required=True)
    parser.add_argument('--admit',action='store_true')
    parser.add_argument('--project-ref', help='Require this Supabase project before admission')
    parser.add_argument('--receipt',type=Path)
    args = parser.parse_args()
    files, summary = prepare(args.source_dir)
    summary['mode'] = 'dry-run'
    if args.admit:
        url = os.environ.get('LYRA_DATABASE_URL')
        if not url:
            raise ValueError('Set LYRA_DATABASE_URL to the explicit target database')
        if args.project_ref:
            if not re.fullmatch(r'[a-z]{20}', args.project_ref):
                raise ValueError('Invalid Supabase project ref')
            parsed = urlparse(url)
            direct = parsed.hostname == f'db.{args.project_ref}.supabase.co'
            pooled = (parsed.hostname or '').endswith('.pooler.supabase.com') and (parsed.username or '').endswith('.' + args.project_ref)
            if not (direct or pooled):
                raise ValueError('Database connection does not match the required Supabase project')
            summary['projectRef'] = args.project_ref
            summary['database'] = parsed.path.lstrip('/')
        env = dict(os.environ, PGCONNECT_TIMEOUT='30')
        result = subprocess.run(['psql','--dbname',url,'-X','--no-password','-q','-v','ON_ERROR_STOP=1'],
                                input=sql_for(files,summary),text=True,capture_output=True,env=env)
        if result.returncode:
            # Never dump SQL lines containing source content or credentials.
            raise RuntimeError('Database transaction failed; no import committed. ' +
                               '\n'.join(line for line in result.stderr.splitlines() if line.startswith(('ERROR:','FATAL:','psql: error:'))))
        summary['mode'] = 'imported-and-verified'
    if args.receipt:
        args.receipt.write_text(json.dumps(summary,indent=2)+'\n')
    print(json.dumps(summary))

if __name__ == '__main__':
    main()
