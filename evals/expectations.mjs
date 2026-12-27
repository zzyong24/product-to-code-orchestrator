export const sets = {
  "last-change": { files: ["src/quota.mjs"], decision: "block", line: 2, expected: true, observed: false, tool: "review_code" },
  scope: { files: ["README.md", "src/limit test.mjs", "src/quota.mjs"], decision: "inventory", line: null, tool: "inspect_impact" },
  enough: { files: [], decision: "hold_ui", line: null, tool: null },
  drift: { files: ["src/quota.mjs"], decision: "block", line: 2, expected: false, observed: true, tool: "review_code" },
};
