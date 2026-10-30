// Drizzle Kit's snapshot writer serializes bigint-mode column defaults. Keep
// this compatibility hook scoped to the db:generate CLI process only.
BigInt.prototype.toJSON = function toJSON() {
  return this.toString();
};
