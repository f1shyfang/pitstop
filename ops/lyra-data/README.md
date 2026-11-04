# Lyra CSV import

Imports the external LinkedIn dataset into the `lyra_import` schema in the
existing Slowlane PostgreSQL database. It does not change application tables,
mark posts approved, or send comments to an AI provider. The current app corpus
importer only accepts complete X posts; these tables are not connected to the
Datasets UI or Relay retrieval.

The admitted snapshot is repository `f1shyfang/lyra_hackathon`, commit
`cfd8cd45039d1f5982cb8af0d7569ffc9b12a414`, directory `data/`.

- `imports`: repository, immutable Git commit and import time.
- `files`: all 21 original CSV texts, headers, SHA-256 and Git blob hashes.
- `source_rows`: every parsed CSV record with file and one-based data-row number.
- `posts`: 458 posts, with company, URL, text and the complete original fields.
- `comments`: 9,344 distinct enriched comment rows; identical rows across files
  collapse while `sources` retains every original location. Different enrichment
  versions of the same comment remain separate. Company follows the linked post;
  source filenames and their company labels are retained in `sources`. The raw
  files contain 18,662 comment rows.

Blank values, risk fields, classifications and timezone-free date strings stay
as supplied. Labels in the source are not independent verification.

To prepare the source directory, save the GitHub contents API response for
`repos/f1shyfang/lyra_hackathon/contents/data?ref=COMMIT` as the `files` property
of `manifest.json`, with a top-level `commit` property. Download each listed file
from that exact commit beside the manifest. The importer verifies each file
against its Git blob SHA and byte count before generating SQL. Source files and
credentials should stay outside Git.

```sh
python3 ops/lyra-data/import.py --source-dir /path/to/source
# Set LYRA_DATABASE_URL securely to the explicit target connection string.
python3 ops/lyra-data/import.py --source-dir /path/to/source --admit \
  --receipt /path/to/receipt.json
```

Requires Python 3 and `psql`. Admission uses one transaction and an advisory lock.
Repeated imports reuse identical sources and verify every stored row. Conflicts
abort instead of overwriting existing data. `schema.sql` manages this separate
source-data schema; application Drizzle tables are untouched.

```sql
SELECT company, count(*) FROM lyra_import.posts GROUP BY company;
SELECT company, count(*) FROM lyra_import.comments GROUP BY company;
SELECT p.post_text, c.comment_text, c.source_data->>'sentiment' AS sentiment
FROM lyra_import.posts p
JOIN lyra_import.comments c USING (commit_sha, company, post_url)
WHERE p.company = 'lyra';
```

The import was verified on an isolated Neon branch before production admission,
including a repeat import and comparison of every parsed stored row with its
source. See `receipt.json` for the production counts and identifiers.
