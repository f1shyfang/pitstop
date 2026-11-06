#!/usr/bin/env python3
"""Read only a prepared, compressed Lyra task packet."""
import re
import sys
from pathlib import Path
if len(sys.argv) not in (2,3) or not re.fullmatch(r'(?:raw|stage|reserve|commit|index)-[0-9]{3}|admission|retrieval-plan',sys.argv[1]):
 raise SystemExit('Invalid packet name')
root=Path(__file__).resolve().parents[2]/'.dataset-storage/lyra-supabase-ops'
data=(root/(sys.argv[1]+'.b64')).read_text()
if len(sys.argv)==3:
 if not sys.argv[2].isdigit() or not 0<=int(sys.argv[2])<=20:raise SystemExit('Invalid chunk number')
 start=int(sys.argv[2])*300000
 data=data[start:start+300000]
sys.stdout.write(data)
