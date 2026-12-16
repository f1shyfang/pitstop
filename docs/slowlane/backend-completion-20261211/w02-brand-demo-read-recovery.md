# Recover the saved product demo read

An incomplete or unavailable media summary now directs the user to the product’s scoped demo read. The demo manager displays loading and offers a retry on a read failure. A successful empty result establishes that no demo is attached. A saved demo retains its private preview and detach action. Attaching or replacing waits for the scoped read and keeps the existing version and upload checks.

The component reproduced a false empty message when the default media page had a continuation cursor. The regression then verified loading, failed read, retry of the same scoped GET, private preview and a genuinely empty successful response. The Brand client suite passed 16 cases. Combined Brand client and media service suites passed 46. The 12 opted-in mounted Brand route cases then passed on guarded PostgreSQL. The fixture namespace and connections were gone afterward. Full TypeScript passed.

The read regression uses controlled client transport. Actual private storage and browser verification remain open for this change.
