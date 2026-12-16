# Instagram provider-reader history

These are byte-preserved external proposals and author evidence. Code files use
`.txt` suffixes and are not active imports. `archive.json` maps every archived
file to its original path and SHA-256. The original legacy provider source is
also retained from existing Git commit `e97b29ff`.

- `instagram-phase1` (`b5708633`): initial 48 tests passed, but independent tests
  exposed mutable original-ID/disclosure/deadline inputs and invalid token handling.
- `instagram-phase1-fixed` (`e9927db4`): immutable caller-input repair passed 62
  and unchanged independent seven; a separate real-clock probe still returned public
  beyond the original 150ms budget after a backward wall-clock step.
- `instagram-phase1-fixed-clock` (`3013637d`): one immutable physical/wall budget
  closes that failure. Author 66 and independent eleven pass. Reviewed declarations
  are relocated to the actual provider reader with import-only changes.

Actual-source adoption and independent reruns are recorded separately under
`verification/instagram-public-evidence-phase1-20261116/`. This provider-only leaf
does not mint user credentials, admit a post, approve platform use, implement the
shared hashtag quota or activate a V3 publication protocol. Missing public
matches remain unknown. No predecessor defect is activated by this archive.
