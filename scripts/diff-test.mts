// Checks src/diff.ts: node --experimental-strip-types scripts/diff-test.mts
import { diffWords } from "../src/diff.ts";
const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) { console.log("FAIL", JSON.stringify(a)); process.exit(1); } };
eq(diffWords("I very like it.", "I very like it."), [{ kind: "same", text: "I very like it." }]);
eq(diffWords("abc", "xyz"), [{ kind: "del", text: "abc" }, { kind: "add", text: "xyz" }]);
eq(diffWords("Can you send to me the report", "Can you send me the report"), [{ kind: "same", text: "Can you send " }, { kind: "del", text: "to " }, { kind: "same", text: "me the report" }]);
eq(diffWords("", "Hi"), [{ kind: "add", text: "Hi" }]);
console.log("diff ok");
