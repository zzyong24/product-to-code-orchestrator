# Rust 工程规范（所有权、显式错误、并发与测试）

仅在项目检测到 `Cargo.toml` 时加载。`rustfmt`、`clippy` 与项目已有 lint 配置优先；本文件
只补充高共识硬边界，不替项目选运行时或框架。

## 1. 所有权与借用边界

- 函数参数优先借用：`&str` 而非 `&String`，`&[T]` 而非 `&Vec<T>`，`&Path` 而非 `&PathBuf`。
- 需要取得所有权时才按值接收；调用方可能复用的数据不要强迫移动。
- `.clone()` 不是消除借用检查错误的默认手段；热路径上的 clone 需说明理由，优先调整作用域或借用结构。
- 共享所有权用 `Arc<T>`（跨线程）或 `Rc<T>`（单线程）；内部可变性分别配 `Mutex`/`RwLock` 或 `RefCell`，不在多线程场景用 `Rc`/`RefCell`。
- 返回引用时保持生命周期简单；复杂生命周期往往说明数据所有者划分不清，先调整结构。
- 公共 API 用 newtype 包装领域值（`struct UserId(u64)`），防止参数错位。
- `unsafe` 默认禁止；确需时最小化范围，并以 `// SAFETY:` 注释写明满足的不变量，配套测试。

## 2. Result 与错误

- 可失败操作返回 `Result<T, E>`；用 `?` 传播，不在中间层吞掉错误。
- 库/领域层用 `thiserror` 定义具体错误枚举，变体携带上下文，底层错误用 `#[from]` 或 `#[source]` 保留链。
- 应用入口层（`main`、CLI、任务边界）可用 `anyhow::Result`，并用 `.context("load config")` 添加上下文。
- 不用 `String` 作为错误类型；调用方需要按类型分支处理。
- 错误信息小写、不以句号结尾，描述失败的操作而非重复底层原因。
- `Option` 转错误用 `.ok_or(Error::NotFound)` / `.ok_or_else(...)`。

## 3. 禁止生产路径 unwrap

- 生产代码禁止 `unwrap()`；`expect("...")` 仅用于由不变量保证不可能失败的地方，消息写明该不变量。
- 禁止 `panic!`、`todo!`、`unimplemented!` 留在生产路径。
- 下标访问可能越界时用 `.get(i)`；整数运算可能溢出时用 `checked_*`/`saturating_*`。
- 在 crate 根启用 `#![deny(clippy::unwrap_used)]`（测试模块可局部 `allow`）。
- 测试代码中 `unwrap()` 可用，但优先让测试返回 `Result<(), Box<dyn Error>>` 并使用 `?`。

## 4. 并发

- 线程间共享状态用 `Arc<Mutex<T>>`；锁持有范围最小，持锁时不做 IO、不 `.await`。
- 异步代码中跨 `.await` 持锁使用 `tokio::sync::Mutex`，或重构为消息传递；`std::sync::Mutex` 守卫不得跨 `.await`。
- 优先消息传递（`mpsc`/`tokio::sync::mpsc`），通道有界以施加背压。
- 每个 `spawn` 的任务保存 `JoinHandle` 并等待或显式取消；用 `JoinSet` 管理一组任务。
- 关闭流程用取消信号（`CancellationToken`、`watch` 通道或关闭通道），任务在 `select!` 中响应。
- 异步上下文中禁止阻塞调用；CPU 密集或同步 IO 放到 `spawn_blocking`。
- 外部等待设置超时（`tokio::time::timeout`）。
- 不用 `static mut`；全局状态用 `OnceLock`/`LazyLock`，并保持只读。

## 5. API 与类型设计

- 公共类型按需派生 `Debug`，值类型再派生 `Clone`、`PartialEq`、`Eq`；含敏感数据的类型手写 `Debug` 并脱敏。
- 构造复杂对象用构造函数或 builder，构造时校验不变量，保持字段私有。
- 状态用 `enum` 建模，`match` 穷尽处理；避免用多个 `bool` 组合表示状态。
- 迭代器链优先于手写索引循环；转换实现 `From`/`TryFrom` 而非随意的 `to_x` 函数。

## 6. 测试

- 单元测试放在同文件的 `#[cfg(test)] mod tests`，测试私有逻辑的不变量；集成测试放 `tests/` 只走公共 API。
- 每个错误变体至少有一个触发它的测试；断言用 `assert!(matches!(result, Err(Error::NotFound)))`。
- 异步测试用 `#[tokio::test]`；时间相关逻辑用暂停时钟（`tokio::time::pause`），不依赖真实 sleep。
- 外部依赖经 trait 注入替身；文件系统用临时目录。
- 修复缺陷先写失败测试。
- 完成前 `cargo fmt --check`、`cargo clippy -- -D warnings`、`cargo test` 全部通过。

## 7. 命名与格式

- 提交前运行 `cargo fmt`；`cargo clippy -- -D warnings` 保持通过。
- 函数、变量、模块用 `snake_case`，类型和 trait 用 `UpperCamelCase`，常量和静态量用 `SCREAMING_SNAKE_CASE`。
- 转换方法按代价命名：`as_` 廉价借用、`to_` 有开销的转换、`into_` 消耗所有权；getter 不加 `get_` 前缀；构造器用 `new` 或 `with_xxx`。
- 魔法数字和字符串提为命名常量；限额、超时等可调值进配置。
- 函数单一职责：超过约 50 行或嵌套超过 3 层时拆分，用 `?` 和提前返回减少嵌套。

## 8. 注释与文档

- crate 根和每个模块用 `//!` 说明职责与边界；库 crate 启用 `#![warn(missing_docs)]`。
- `pub` 项用 `///` 写清行为；可能失败的函数加 `# Errors`，可能 panic 的加 `# Panics`，`unsafe fn` 加 `# Safety`。
- 幂等、重试、并发、状态流转和业务特判处写行内注释，说明为什么这样做、保护什么不变量。
- 注释随代码同步修改；不保留注释掉的代码；`TODO` 写明原因和任务 ID；不复述代码。

## 9. 完成前自检

- [ ] 生产路径无 `unwrap()`/`panic!`/`todo!`；`expect` 都写明不变量。
- [ ] 错误类型带上下文且保留 source 链。
- [ ] 无跨 `.await` 的同步锁守卫；每个 spawn 的任务都有等待或取消路径。
- [ ] 模块有 `//!` 说明，`pub` 项有 `///` 文档，README 代码地图已更新。
- [ ] 命名符合第 7 节；无魔法值、无注释掉的代码。
