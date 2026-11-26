# Prospective migration source

These files preserve unfinished migration proposals for incremental GitHub
backup. They do not register a migration or activate a typed schema.

The Advertising 0031 SQL is copied byte for byte from the independently tracked
native prototype into the Advertising infrastructure staging directory. Its
schema text here contains proposed columns only; native constraints and normal
CLI metadata still require integration after migration 0030 is accepted.

See the individual unit records for tested source hashes and limitations.
Do not apply these proposals to production or include them in the journal
without the canonical fresh/upgrade/catalog/history checks.
