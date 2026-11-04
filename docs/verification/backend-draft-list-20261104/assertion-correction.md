# Contract assertion correction note

This is a worker-reported explanation, not raw captured failure output. Root observed the first portable run finish with5passes/1failure at the error assertion. The original full output was overwritten; it is not available as retained evidence.

The initial assertion compared the error object exactly to code and message, excluding Identity's generated requestId. The correction uses toMatchObject for the required generic code/message and separately requires requestId. The final committed test retains both generic fields. Final raw6pass logs are in contract-final.log. No product source was changed for this correction.

The first lifecycle test also returned500 with only migration0007 in its fixture. Adding established migrations0015 and0016 made the existing PATCH operation succeed; the final fixture and implementation-lifecycle.log show that result. Root observed the failing run, but its full transient log was not retained. This is a fixture correction, not a claimed product regression fix.
