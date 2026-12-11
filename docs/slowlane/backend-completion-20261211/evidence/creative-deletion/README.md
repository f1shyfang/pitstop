# Evidence copies

Plaintext `.log` files are presentation copies with line endings, trailing whitespace and blank EOF lines normalized. No result or diagnostic text is removed. Exact original bytes are retained in `raw/*.gz`; `raw-artifacts.json` records their original SHA256 hashes. Independent reports refer to those raw hashes.

The historical source patch is stored only as `raw/creative-populated-upgrade-test.patch.gz`, because blank patch-context lines intentionally contain spaces. Decompress it before applying to the pinned195a checkout. The helper and invocation artifacts record the remaining reproduction inputs. Native source/effect boundaries and original failed runs remain explicit in the verification report.
