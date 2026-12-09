import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const read = (relative) => fs.readFileSync(path.join(ROOT, relative), "utf8");

test("BUILD scopes optional cleanup to actual changes without adding governance", () => {
  const build = read("workflows/v3-4-build.md");
  const gate = read("gates/13-tdd-gate.md");
  const agent = read("process/harness/coding-agent.md");

  for (const source of [build, gate, agent]) {
    assert.match(source, /RED|失败测试/i);
    assert.match(source, /GREEN|变绿|通过/i);
    assert.match(source, /行为不变|behavior-preserving/i);
    assert.match(source, /重跑.*聚焦|rerun.*focused/is);
  }
  assert.match(build, /有实际修改才重跑/);
  assert.match(agent, /可选的行为不变整理/);

  const modules = JSON.parse(read("process/modules.config.example.json"));
  const steps = Object.values(modules.modules ?? {}).flatMap((module) => module.tasks ?? []);
  assert.equal(steps.some((step) => /refactor|重构/i.test(String(step))), false);
  assert.doesNotMatch(build + gate, /REFRACTOR[_ -](?:LEDGER|ARTIFACT|STAGE)|重构(?:台账|工件|阶段)/i);
});

test("BUILD selects useful RED cases and does not manufacture ceremonial tests", () => {
  const build = read("workflows/v3-4-build.md");
  const gate = read("gates/13-tdd-gate.md");
  const combined = `${build}\n${gate}`;

  assert.match(combined, /bug|缺陷/i);
  assert.match(combined, /parser|解析器/i);
  assert.match(combined, /data|数据/i);
  assert.match(combined, /security|安全/i);
  assert.match(combined, /探索性\s*UI|exploratory UI/i);
  assert.match(combined, /纯样式|style-only/i);
  assert.match(combined, /文档|documentation/i);
  assert.match(combined, /不.*(?:制造|强求|伪造).*失败测试|do not manufacture.*failing test/is);
});

test("界面语言按实际产品需求启用，不制造第二语言与空语言包", () => {
  const ui = read("rules/ui-implementation-rules.md");
  assert.match(ui, /中文产品可只支持中文/);
  assert.match(ui, /不为脚手架预设第二语言/);
  assert.match(ui, /同步所有已声明语言/);
  assert.match(ui, /键一致性检查/);
  assert.match(ui, /无界面的项目不建语言包/);
  assert.doesNotMatch(ui, /at least one additional supported locale|必须.*zh-CN.*en-US/i);
});

test("BUILD carries compact placement, naming, and comment hygiene without another handbook", () => {
  const build = read("workflows/v3-4-build.md");

  assert.match(build, /谁拥有|owner/i);
  assert.match(build, /Create\s*\/\s*Modify\s*\/\s*Test/i);
  assert.match(build, /不应触碰|must not touch/i);
  assert.match(build, /同一概念.*同名|same concept.*same name/is);
  assert.match(build, /注释.*为什么|comments?.*why/is);
  assert.match(build, /不.*复述代码|do not narrate.*code/is);
});

test("obsolete duplicate backend TDD rule is removed from the active skill", () => {
  assert.equal(fs.existsSync(path.join(ROOT, "rules/backend-tdd-rules.md")), false);
});

test("BUILD 每片有片内 review 与 review 后重构，区别于 maintenance 正式审核", () => {
  const build = read("workflows/v3-4-build.md");
  const review = read("prompts/slice-review.md");

  assert.match(build, /prompts\/slice-review\.md/);
  assert.match(build, /片内 review[\s\S]{0,120}不是 maintenance 正式审核/);
  assert.match(build, /review 后重构[\s\S]{0,40}不改行为/);
  assert.match(build, /代码地图/);
  assert.match(review, /独立上下文/);
  assert.match(review, /自查/);
  assert.match(review, /blocker[\s\S]*nit/);
  assert.match(review, /review: <通过\|需修复>/);
  assert.match(review, /不生成报告文件/);
  assert.match(review, /\*\*安全\*\*[\s\S]{0,200}不拼接用户输入/);
  assert.match(build, /feat\(<T-id>\)[\s\S]{0,120}refactor\(<T-id>\)/);
  assert.match(build, /templates\/PROJECT_README_TEMPLATE\.md/);
  const readme = read("templates/PROJECT_README_TEMPLATE.md");
  for (const section of ["## 怎么跑", "## 接口示例", "## 代码地图", "## 验证"]) assert.ok(readme.includes(section), section);
  assert.match(read("process/harness/coding-agent.md"), /prompts\/slice-review\.md/);
});

test("SKILL 子命令只执行单步并停，路由与项目入口一致", () => {
  const skill = read("SKILL.md");
  const router = read("prompts/stage-router.md");
  const agents = read("AGENTS_TEMPLATE.md");

  for (const command of ["init", "plan", "spec-review", "contract", "design", "build", "review", "refactor", "test", "ship", "status"]) {
    assert.match(skill, new RegExp("\\| `" + command + "[ `]"), `SKILL.md 缺少子命令 ${command}`);
  }
  assert.match(skill, /只执行该步[\s\S]{0,60}停/);
  assert.match(router, /子命令[\s\S]{0,40}只执行对应步骤/);
  assert.match(agents, /子命令指定单步[\s\S]{0,20}即停/);
});

test("每个语言规则包都覆盖命名、格式、面向人的注释与代码地图", () => {
  const docMarker = { java: /package-info\.java[\s\S]*Javadoc/, go: /Package task/, python: /docstring/, typescript: /TSDoc/, rust: /\/\/!/ };
  for (const [lang, marker] of Object.entries(docMarker)) {
    const pack = read(`rules/lang/${lang}.md`);
    assert.match(pack, /## \d+\. 命名与格式/, `${lang} 缺命名与格式`);
    assert.match(pack, /## \d+\. 注释与文档/, `${lang} 缺注释与文档`);
    assert.match(pack, /## \d+\. 完成前自检[\s\S]*代码地图/, `${lang} 自检缺代码地图`);
    assert.match(pack, /为什么这样做/, `${lang} 缺行内注释原因要求`);
    assert.match(pack, /不复述代码/, `${lang} 缺不复述代码`);
    assert.match(pack, marker, `${lang} 缺语言文档注释约定`);
  }
});

test("片内 review 在检查门、自治工作者、PLAN 与面向人的文档中口径一致", () => {
  const gate = read("gates/13-tdd-gate.md");
  const worker = read("process/harness/coding-agent.md");
  const build = read("workflows/v3-4-build.md");
  const plan = read("workflows/v3-1-plan.md");
  const readme = read("README.md");

  assert.match(gate, /slice-review\.md[\s\S]{0,160}未修复 blocker 时不得 PASS/);
  assert.match(worker, /refactor` 提交[\s\S]{0,80}--commit <最后一个提交>/);
  assert.doesNotMatch(worker, /创建一个提交/);
  assert.match(build, /第 3 步的整理合成一个 `feat/);
  assert.match(build, /没有修改就不建空提交/);
  assert.match(plan, /5–7 个待澄清问题[\s\S]{0,80}默认假设/);
  assert.match(readme, /### 子命令速查/);
  for (const command of ["init", "plan", "build T-001", "review T-001", "refactor T-001", "status"]) {
    assert.ok(readme.includes("| `" + command), `README 速查缺 ${command}`);
  }
  const version = read("VERSION").trim();
  for (const doc of ["docs/user-guide.zh-CN.md", "docs/skill-file-map.zh-CN.md"]) {
    assert.ok(read(doc).includes(version), `${doc} 未对应 ${version}`);
  }
});
