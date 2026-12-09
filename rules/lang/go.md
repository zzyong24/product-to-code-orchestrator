# Go 工程规范（Effective Go + Uber Go Style）

仅在项目检测到 `go.mod` 时加载。`gofmt`/`goimports`、`go vet` 与项目已有 linter 配置优先；
本文件只补充高共识硬边界，不替项目选框架。

## 1. 包与接口

- 包名短小、小写、单数，无下划线；不建 `util`、`common`、`helpers` 杂物包。
- 接口由使用方定义且保持小（1–3 个方法）；生产方返回具体类型：“接受接口，返回结构体”。
- 编译期断言实现关系：`var _ Store = (*pgStore)(nil)`。
- 导出标识符都有以名字开头的文档注释；未导出的实现细节不要导出“以备后用”。
- 不用 `init()` 做 IO 或复杂初始化；依赖在 `main` 中显式构造并注入。
- 禁止可变全局状态；需要的单例经构造函数注入，便于测试替换。

## 2. context 传递与取消

- 凡是 IO、阻塞或可能耗时的函数，第一个参数是 `ctx context.Context`。
- 不把 context 存进结构体字段；不传 `nil` ctx，未知时用 `context.TODO()`。
- 超时在调用边界设置：`ctx, cancel := context.WithTimeout(ctx, d)` 后立即 `defer cancel()`。
- 循环、select、长任务必须响应 `<-ctx.Done()` 并返回 `ctx.Err()`。
- `context.WithValue` 只放请求作用域元数据（trace ID、认证主体），键用未导出类型；不传业务参数。
- HTTP 服务端使用 `r.Context()`；出站请求用 `http.NewRequestWithContext`。

## 3. 错误处理

- 每个 error 都要处理；禁止 `_ = f()` 丢弃可能失败的结果（确属无害时注释说明）。
- 一个错误只处理一次：要么包装后返回，要么记录日志并降级，不要既打日志又返回。
- 包装带操作上下文：`fmt.Errorf("load order %s: %w", id, err)`；需要被调用方判断时用 `%w`。
- 判断用 `errors.Is` / `errors.As`，不比较 `err.Error()` 字符串。
- 预期错误定义哨兵 `var ErrNotFound = errors.New("not found")` 或自定义错误类型；错误信息小写、无句号。
- `panic` 只用于不可恢复的编程错误；库代码不 panic 给调用方；`recover` 只在 goroutine/请求边界兜底。
- 先处理错误并提前返回，保持主路径不缩进。

## 4. goroutine 生命周期

- 每启动一个 goroutine 都要回答：谁让它停止、谁等待它结束。
- 用 `errgroup.WithContext` 或 `sync.WaitGroup` 等待；任一失败要取消其他任务。
- 禁止 fire-and-forget；后台循环需要 stop 信号（ctx 或 done channel）并在关闭时等待退出。
- 并发数要有上限（worker pool、`errgroup.SetLimit`、信号量），不按输入规模无限开 goroutine。
- 循环内启动 goroutine 时显式传参，不依赖闭包捕获易变变量。
- goroutine 内的 panic 不会被调用方捕获；长驻 worker 在边界 recover 并上报。

## 5. channel 与 mutex 边界

- channel 用于传递所有权与编排；mutex 用于保护共享状态。不要用 channel 实现锁。
- 只有发送方关闭 channel，且只关闭一次；接收方不关闭。
- channel 默认无缓冲或缓冲为 1；更大缓冲需要说明容量依据。
- 发送/接收都放进带 `ctx.Done()` 的 `select`，避免永久阻塞导致泄漏。
- `sync.Mutex` 作为结构体字段时不要嵌入导出；含锁结构体不可复制（传指针）。
- 锁粒度最小；持锁期间不做 IO、不调用外部回调。
- 读多写少再用 `RWMutex`；计数器用 `sync/atomic`。

## 6. 数据与资源

- `defer` 关闭资源紧跟在成功获取之后：`f, err := os.Open(p); if err != nil {...}; defer f.Close()`。
- 写文件时检查 `Close()` 的错误；HTTP 响应体必须 `defer resp.Body.Close()`。
- 在 API 边界复制传入/传出的 slice 与 map，防止调用方修改内部状态。
- 已知容量时预分配：`make([]T, 0, n)`。
- 不在生产路径使用 `http.DefaultClient` 无超时请求；自建 `http.Client{Timeout: ...}`。
- SQL 只用占位符参数；`rows` 必须 `Close` 并检查 `rows.Err()`。

## 7. 测试

- 表驱动测试：`tests := []struct{ name string; in X; want Y; wantErr error }{...}`，配合 `t.Run(tt.name, ...)`。
- 断言失败信息格式：`got %v, want %v`；比较复杂结构用 `cmp.Diff`。
- 测试辅助函数调用 `t.Helper()`；资源清理用 `t.Cleanup`；临时目录用 `t.TempDir()`。
- 可并行的测试调用 `t.Parallel()`，且不共享可变状态。
- 依赖经小接口注入替身；HTTP 用 `httptest.Server`，不打真实外网。
- 并发代码必须 `go test -race ./...` 通过；不要用 `time.Sleep` 等待结果，用 channel/条件同步或可控时钟。
- 修复缺陷先写失败的表驱动用例。

## 8. 命名与格式

- 提交前运行 `gofmt`/`goimports`；项目有 `golangci-lint` 配置时保持通过，没有时不为此新增。
- 包名是简短的小写单词，不用下划线、复数，不建 `util`/`common`/`helper` 杂物包；调用处不重复包名（`task.Store`，不写 `task.TaskStore`）。
- 标识符用 MixedCaps；缩写整体同大小写（`taskID`、`ServeHTTP`、`parseURL`）。接收者名用类型的一两个字母，并且同一类型保持一致。
- getter 不加 `Get` 前缀（`Owner()`）；单方法接口用 `-er` 结尾；哨兵错误命名 `ErrXxx`，错误类型命名 `XxxError`；错误信息小写开头、不加句号。
- 魔法数字和字符串提为命名常量；限额、超时等可调值进配置。
- 函数单一职责：超过约 50 行或嵌套超过 3 层时拆分，用提前返回处理错误分支。

## 9. 注释与文档

- 每个包有包注释（`// Package task ...`，放在 `doc.go` 或主文件顶部），说明职责与边界（放什么、不放什么）。
- 导出标识符的文档注释以名字开头，写清行为、参数约束、返回的错误，以及是否并发安全。
- 幂等、重试、并发、状态流转和业务特判处写行内注释，说明为什么这样做、保护什么不变量。
- 注释随代码同步修改；不保留注释掉的代码；`TODO` 写明原因和任务 ID；不复述代码。

## 10. 完成前自检

- [ ] `gofmt`、`go vet ./...`、`go test -race ./...` 通过；项目有 lint 配置时 lint 通过。
- [ ] 每个包有包注释，导出标识符有文档注释，README 代码地图已更新。
- [ ] 命名符合第 8 节；无魔法值、无注释掉的代码。
- [ ] 每个 goroutine 有退出路径；所有阻塞操作可被 ctx 取消。
- [ ] 错误带上下文包装且只处理一次；无被忽略的 error。
