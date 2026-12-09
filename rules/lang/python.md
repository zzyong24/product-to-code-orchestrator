# Python 工程规范（Type Hints + 显式异常 + pytest）

仅在项目检测到 `pyproject.toml`、`requirements.txt` 或 `.py` 源码时加载。项目已有的
格式化与 lint（ruff/black/mypy/pyright）配置优先；本文件不替项目选框架或 Python 版本。

## 1. 类型注解

- 公共函数、方法、类属性都写完整类型注解，包括返回值 `-> None`。
- 使用内置泛型与联合写法：`list[str]`、`dict[str, int]`、`X | None`（老版本加 `from __future__ import annotations`）。
- 禁止用 `Any` 逃避建模；未知外部数据用 `object` 并收窄，或在边界解析成数据类/模型。
- 参数接受抽象类型（`Iterable`、`Mapping`、`Sequence`），返回具体类型。
- 结构化数据用 `@dataclass(frozen=True, slots=True)`、`NamedTuple` 或项目已有的 pydantic 模型；不在模块间传裸 `dict`。
- 有限取值用 `Enum` 或 `Literal`；依赖注入的协作者用 `Protocol` 描述。
- `cast()` 与 `# type: ignore` 只在确有保证时使用，并写明原因（`# type: ignore[attr-defined]  # 原因`）。
- 项目配置了 mypy/pyright 时，类型检查通过是完成标准的一部分。

## 2. 边界校验

- HTTP 请求、外部 API 响应、配置文件、环境变量、消息队列数据在进入业务逻辑前解析并校验。
- 配置在启动时集中加载为只读对象，缺失必填项立即失败；业务代码不直接读 `os.environ`。
- 校验失败返回结构化错误，不把内部异常栈回给调用方。

## 3. 异常

- 禁止裸 `except:` 与吞掉异常的 `except Exception: pass`。
- 只捕获能处理的具体异常；捕获范围尽量小，`try` 块只包住可能失败的那一行或几行。
- 转换异常时保留因果链：`raise OrderError("load failed") from exc`。
- 为领域定义异常层级（`class AppError(Exception)`，下派生具体错误），调用方按类型处理。
- 不用 `assert` 做运行时校验（`-O` 会移除）；显式 `if ...: raise ValueError(...)`。
- 日志用 `logger.exception(...)` 记录栈；日志参数用 `%s` 占位延迟格式化；不记录密钥、令牌和个人数据。
- 可变默认参数禁止：`def f(items: list[str] | None = None)`，函数内再创建。

## 4. 资源与上下文管理

- 文件、锁、连接、事务、临时目录一律 `with` 管理；自定义资源实现上下文管理器或用 `contextlib.contextmanager`。
- 多个动态资源用 `contextlib.ExitStack`。
- 路径用 `pathlib.Path`；文本读写显式 `encoding="utf-8"`。
- 子进程用参数列表调用 `subprocess.run([...], check=True, timeout=...)`，禁止 `shell=True` 拼接用户输入。
- SQL 只用参数绑定，不用 f-string 拼接。
- 网络请求必须设置超时；重试只用于幂等操作并带退避上限。

## 5. 异步

- `async` 函数内禁止阻塞调用（`time.sleep`、同步 HTTP/数据库驱动、大文件同步 IO）；改用异步库或 `asyncio.to_thread`。
- 并发任务用 `asyncio.TaskGroup`（3.11+）或带异常处理的 `gather`；不留无人等待的 `create_task`，必要时保存引用并在关闭时取消。
- 外部等待加超时：`async with asyncio.timeout(seconds):` 或 `asyncio.wait_for`。
- 不吞 `asyncio.CancelledError`；清理后重新抛出。
- 异步资源用 `async with`；并发数用 `asyncio.Semaphore` 限制。
- 多个协程共享可变状态时用 `asyncio.Lock`，读-改-写不跨 `await` 裸露。

## 6. 模块结构

- 模块级不做 IO 与重计算；入口放在 `if __name__ == "__main__":` 或框架入口。
- 业务逻辑与 IO 分离：纯函数处理数据，适配层负责数据库、HTTP、文件。
- 禁止 `from x import *` 与循环导入；共享类型抽到独立模块。
- 时间用带时区的 `datetime`（`datetime.now(tz=UTC)`），金额用 `Decimal`。

## 7. pytest 聚焦测试

- 测试公共行为与边界；一个测试一个行为，名称描述预期（`test_rejects_duplicate_order`）。
- 用 fixture 构造依赖，作用域最小化；共享 fixture 放 `conftest.py`。
- 多组输入用 `@pytest.mark.parametrize`；异常用 `with pytest.raises(OrderError, match="..."):`。
- 文件系统用 `tmp_path`，环境变量与属性替换用 `monkeypatch`；不改全局状态不还原。
- 只在外部边界打桩（HTTP、时钟、第三方 SDK）；不 mock 被测模块自身的内部函数。
- 异步测试用项目已有插件（pytest-asyncio/anyio）；不使用 `sleep` 等待结果。
- 修复缺陷先写失败用例；完成前项目测试、类型检查与 lint 全部通过。

## 8. 命名与格式

- 按项目配置运行格式化与 lint（`ruff format`/`black`、`ruff check`）；没有配置时遵循 PEP 8，不为此新增工具。
- 模块、函数、变量用 `snake_case`，类用 `PascalCase`，常量用 `UPPER_SNAKE_CASE`，内部实现加单下划线前缀；布尔用 `is_`/`has_`/`can_` 前缀。不用拼音、自造缩写和单字母名（循环下标除外）。
- import 分三组：标准库、第三方、本项目，组间空一行；使用绝对导入。
- 魔法数字和字符串提为命名常量或 `Enum`；限额、超时等可调值进配置。
- 函数单一职责：超过约 50 行或嵌套超过 3 层时拆分；参数超过 3 个时其余改为仅限关键字（`*`）或使用 dataclass 参数对象。

## 9. 注释与文档

- 每个模块开头写模块 docstring，说明职责与边界。
- 公开类和函数写 docstring（PEP 257，风格跟随项目，默认 Google 风格）：做什么、`Args` 的约束、`Returns` 的含义、`Raises` 的触发条件；简单属性除外。
- 幂等、重试、并发、状态流转和业务特判处写行内注释，说明为什么这样做、保护什么不变量。
- 注释随代码同步修改；不保留注释掉的代码；`TODO` 写明原因和任务 ID；不复述代码。

## 10. 完成前自检

- [ ] 格式化、lint、类型检查与 pytest 全部通过。
- [ ] 模块有 docstring，公开类和函数有 docstring，README 代码地图已更新。
- [ ] 命名符合第 8 节；无 `import *`、无魔法值、无注释掉的代码。
