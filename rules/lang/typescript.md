# TypeScript 工程规范（Strict TS + Node/Web）

仅在项目检测到 `package.json` 或 `tsconfig.json` 时加载。纯 JavaScript 项目同样适用其中的
边界校验、异步与模块规则。项目已有 lint/format 配置优先；本文件不替项目选框架。

## 1. 编译器基线

- `tsconfig` 开启 `strict: true`；新项目同时开启 `noUncheckedIndexedAccess`、`noImplicitOverride`、`noFallthroughCasesInSwitch`。
- 类型检查（`tsc --noEmit` 或框架等价命令）是完成标准的一部分，不能只依赖打包器“能编译”。
- 不为通过编译而放宽 `tsconfig` 或在文件头加 `// @ts-nocheck`。

## 2. 禁 any 与断言绕过

- 禁止显式 `any`；未知数据用 `unknown`，经类型守卫或 schema 收窄后使用。
- 禁止用 `as X` 把未校验数据“变成”可信类型；`as` 只用于编译器确实无法推断、且已在运行时保证的场景，并就近注释原因。
- 禁止 `as unknown as X` 双重断言、非空断言 `!` 掩盖可能的 `undefined`。
- `@ts-ignore` 禁用；确需时用 `@ts-expect-error` 并写明原因，便于失效时报错。
- 优先 `satisfies` 校验字面量形状，同时保留精确推断类型。
- 泛型参数要有约束（`<T extends Record<string, unknown>>`），不要用 `Function`、`Object`、`{}` 作类型。

## 3. 边界 schema 校验

- 所有进入系统的数据都在边界校验：HTTP 请求体/查询参数、外部 API 响应、消息队列、`JSON.parse` 结果、`localStorage`、环境变量。
- 使用项目已有的 schema 库（如 zod/valibot）或手写类型守卫；类型从 schema 推导（`z.infer<typeof Schema>`），避免类型与校验两处漂移。
- 校验失败返回结构化错误（字段路径 + 原因），不要把原始异常栈回给客户端。
- 环境变量在启动时一次性解析成只读配置对象；缺失必填项立即失败，不在业务代码里散读 `process.env`。
- 对外 API 响应类型与内部领域类型分离，序列化前显式映射，避免泄露内部字段。

## 4. 类型建模

- 状态用可辨识联合（`{ status: "loading" } | { status: "ok"; data: T } | { status: "error"; error: E }`），用 `switch` + `never` 穷尽检查。
- 不用宽泛的 `string` 表示有限取值；用字面量联合或 `as const` 对象。
- 优先 `readonly` 字段与 `ReadonlyArray`；不就地修改函数入参。
- 标识符类领域值可用品牌类型（`type UserId = string & { readonly __brand: "UserId" }`）防止混用。
- `null` 与 `undefined` 在项目内约定一种表示“无值”，不要混用。

## 5. 异步与错误

- 每个 Promise 都被 `await`、返回或显式 `void` 并附 `.catch`；开启 `no-floating-promises` 类规则。
- 不在 `forEach` 里写 `async` 回调；顺序执行用 `for...of` + `await`，并发用 `Promise.all`，需要部分成功用 `Promise.allSettled`。
- 并发要有上限（批处理或并发池），不对无界输入直接 `Promise.all`。
- `catch (error)` 中 `error` 是 `unknown`；先 `instanceof Error` 收窄再读取属性。
- 抛出 `Error` 子类并保留 `cause`：`throw new OrderError("load failed", { cause: err })`；不抛字符串或普通对象。
- 网络请求设置超时并可取消（`AbortController`/`AbortSignal.timeout`）；组件卸载或请求被替代时取消。
- 防竞态：用户快速切换时丢弃过期响应（请求序号、AbortController 或框架的取消机制），不要后到的旧结果覆盖新状态。
- 可失败的读-改-写用乐观锁/版本号或单写者队列，不依赖“通常不会同时发生”。
- Node 进程注册 `unhandledRejection` 处理并记录后退出，不静默继续。

## 6. 模块缝

- 一个模块一个职责，经显式导出的公共 API 访问；不跨模块导入内部文件（`../other/internal/x`）。
- I/O（HTTP、数据库、文件、时间、随机数）经注入的接口或参数传入，纯逻辑与副作用分离。
- 禁止循环依赖；出现时抽出共享类型模块或调整依赖方向。
- 避免默认导出，使用具名导出以便重命名与检索。
- 前端：数据获取、状态与展示分层；组件不直接拼接请求 URL 或解析原始响应。
- 不在生产代码中保留 `console.log` 调试输出；用项目日志器并避免记录令牌、密码和个人数据。

## 7. 安全基线

- 不拼接用户输入到 SQL、shell 命令或 HTML；使用参数化查询、参数数组调用子进程、框架的转义渲染。
- 禁止 `eval`、`new Function` 与未净化的 `innerHTML`/`dangerouslySetInnerHTML`。
- 依赖新增前确认维护状态与许可；锁文件随改动提交。

## 8. 测试

- 测试项目已有的测试框架（Vitest/Jest/node:test），测公共行为而非私有实现。
- 边界 schema 测有效、缺字段、错类型、多余字段等输入；状态联合测每个分支。
- 异步测试必须 `await` 断言；用假定时器或可控时钟，不用真实 `setTimeout` 等待。
- 外部 HTTP 用请求拦截/替身，不打真实网络；类型层面的保证可用 `expectTypeOf` 或编译期测试覆盖。
- 完成前类型检查、lint 与测试命令全部通过。

## 9. 命名与格式

- 按项目配置运行格式化与 lint（Prettier、ESLint/Biome）；没有配置时不为此新增工具，保持与周边代码一致。
- 变量和函数用 `camelCase`，类型、类和组件用 `PascalCase`，真正的常量用 `UPPER_SNAKE_CASE`；接口不加 `I` 前缀；布尔用 `is`/`has`/`can` 前缀。文件命名跟随项目，没有约定时用 kebab-case。
- 函数名用动词短语，事件处理用 `handleXxx`/`onXxx`；不用拼音、自造缩写和单字母名（循环下标除外）。
- 魔法数字和字符串提为命名常量或字面量联合类型；限额、超时等可调值进配置。
- 函数单一职责：超过约 50 行或嵌套超过 3 层时拆分，用提前返回处理错误分支；参数超过 3 个时改用对象参数。

## 10. 注释与文档

- 每个模块开头用一段注释说明职责与边界。
- 导出的函数、类型和类写 TSDoc（`/** */`）：做什么、`@param` 的约束、`@returns` 的含义、`@throws` 的触发条件。
- 幂等、重试、并发、状态流转和业务特判处写行内注释，说明为什么这样做、保护什么不变量。
- 注释随代码同步修改；不保留注释掉的代码；`TODO` 写明原因和任务 ID；不复述代码。

## 11. 完成前自检

- [ ] 类型检查、格式化、lint 与测试全部通过；无 `any` 和未校验的 `as`。
- [ ] 模块有职责说明，导出项有 TSDoc，README 代码地图已更新。
- [ ] 命名符合第 9 节；无魔法值、无注释掉的代码。
