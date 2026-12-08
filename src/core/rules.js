const OPERATORS = {
  ">": (value, threshold) => value > threshold,
  ">=": (value, threshold) => value >= threshold,
  "<": (value, threshold) => value < threshold,
  "<=": (value, threshold) => value <= threshold,
  "==": (value, threshold) => value === threshold,
  "!=": (value, threshold) => value !== threshold
};

export function evaluateRules(sample, rules) {
  if (!sample || !sample.values || !Array.isArray(rules) || rules.length > 32) {
    throw new TypeError("Invalid sample or rule set.");
  }
  return rules.filter((rule) => {
    if (!rule || typeof rule.field !== "string" || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(rule.field)) {
      throw new TypeError("Rule field is invalid.");
    }
    if (!Object.hasOwn(OPERATORS, rule.operator) || !Number.isFinite(rule.threshold)) {
      throw new TypeError("Rule operator or threshold is invalid.");
    }
    const value = sample.values[rule.field];
    return typeof value === "number" && Number.isFinite(value) && OPERATORS[rule.operator](value, rule.threshold);
  });
}
