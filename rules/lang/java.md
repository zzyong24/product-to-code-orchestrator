# Java 工程规范（JDK 17/21 + Spring Boot）

仅在项目检测到 `pom.xml`、`build.gradle` 或 `.java` 源码时加载。项目已有约定（格式化器、
ArchUnit、错误码表）优先；本文件只补充社区高共识的硬边界，不替项目选框架或升级版本。

## 1. 分层与依赖方向

- 固定方向：`controller → service → repository/client`；下层不得引用上层类型。
- Controller 只做协议转换：入参校验、DTO ↔ 命令对象映射、HTTP 状态码；不写业务分支、不直接调 repository。
- 业务规则放在 service/domain；repository 只做持久化，不做跨聚合编排。
- 对外 DTO 与 JPA Entity 分离；Entity 不直接序列化出 API，避免懒加载异常和字段泄露。
- DTO、值对象优先 `record`；需要不可变集合时用 `List.copyOf` / `Map.copyOf`。
- 包按业务能力划分（`order/`、`payment/`），不要按技术层堆一个全局 `utils/`。

## 2. 依赖注入

- 只用构造器注入：字段 `private final`，单构造器省略 `@Autowired`；禁止字段注入与 setter 注入。
- 出现循环依赖时拆职责，不用 `@Lazy` 或 setter 掩盖。
- 配置用 `@ConfigurationProperties` + `record` 绑定并加 `@Validated`；不要在业务代码里散落 `@Value`。
- 外部依赖（HTTP、MQ、时钟、ID 生成器）经接口注入，测试可替换；用注入的 `Clock`，不直接 `Instant.now()`。

## 3. 事务边界

- `@Transactional` 放在 service 的 public 方法上，一个用例一个事务；controller 和 repository 不声明业务事务。
- 同类内部 `this.method()` 调用不会经过代理，事务/异步注解不生效；需要独立事务时拆到另一个 bean。
- 只读查询标 `@Transactional(readOnly = true)`。
- 默认只对 RuntimeException 回滚；受检异常需要回滚时显式 `rollbackFor`。
- 事务内禁止远程调用、发消息、长耗时 IO；需要“提交后再发”用 `@TransactionalEventListener(phase = AFTER_COMMIT)` 或 outbox。
- 批量写入分批提交，避免长事务锁表；查询列表注意 N+1，用 fetch join / `@EntityGraph`。

## 4. 异常与错误码

- 定义领域异常基类（如 `BusinessException(ErrorCode code, String detail)`），错误码是稳定枚举，不用魔法字符串。
- 全局 `@RestControllerAdvice` 统一映射：业务异常 → 4xx + 错误码；未知异常 → 500 + 通用文案，细节只进日志。
- 禁止吞异常：`catch (Exception e) {}`、只打印不处理、`e.printStackTrace()` 都不允许。
- 包装重抛必须保留 cause：`throw new XxxException(code, msg, e)`。
- 日志用 SLF4J 占位符 `log.warn("order {} failed", id, e)`；不拼接字符串，不记录密码、token、完整证件号。
- 不用异常做正常控制流；可预期的“不存在”用 `Optional` 或明确返回值表达。

## 5. Null 与 Optional

- `Optional` 只用于返回值；不作字段、方法参数或集合元素。
- 禁止裸 `optional.get()`；用 `orElseThrow(() -> new NotFoundException(...))` / `map` / `orElse`。
- 集合返回空集合，不返回 `null`。
- 入参边界用 Bean Validation（`@NotNull`、`@Size`、`@Valid`）+ `Objects.requireNonNull`；内部不层层防御式判空。
- 金额用 `BigDecimal`（字符串构造，比较用 `compareTo`），时间用 `java.time` 并显式时区；禁用 `double` 记账、`Date`/`Calendar`。

## 6. 并发、幂等与锁

- 不手动 `new Thread()`；用受管 `ExecutorService`/`ThreadPoolTaskExecutor`，有界队列 + 拒绝策略 + 命名线程。
- JDK 21 虚拟线程适合阻塞 IO；不要在虚拟线程里长时间持有 `synchronized` 包住的阻塞调用，改用 `ReentrantLock`。
- 共享可变状态优先不可变对象或 `ConcurrentHashMap`/原子类；复合操作用 `compute`/`merge`，不是先 get 再 put。
- 写接口幂等：客户端幂等键 + 数据库唯一约束兜底；重复请求返回首次结果，不重复扣减。
- 并发更新：乐观锁 `@Version` 处理冲突并给出可重试错误；只有确需时才 `SELECT ... FOR UPDATE`，并固定加锁顺序。
- 分布式锁必须有过期时间与持有者校验，释放前比对；锁不能替代数据库唯一约束。
- `CompletableFuture` 必须指定执行器并处理 `exceptionally`/`handle`；禁止 fire-and-forget 丢异常。
- `@Async`、`@Scheduled` 任务要有超时与异常日志，并能被优雅停机中断。

## 7. 资源与 IO

- `InputStream`、`Connection`、`ResultSet` 等一律 try-with-resources。
- 外部 HTTP 调用设置连接/读取超时；重试只用于幂等操作，带退避与上限。
- SQL 只用参数绑定（JPA 参数、`JdbcTemplate` 占位符）；禁止字符串拼接用户输入。

## 8. 测试（JUnit 5）

- 测试打在接口缝上：service 用例测试替换 repository/client；不测 private 方法，不断言实现细节。
- 结构 Arrange / Act / Assert；名称描述行为（`rejectsDuplicateOrderWithSameIdempotencyKey`）。
- 断言用 AssertJ；异常断言用 `assertThatThrownBy(...).isInstanceOf(...).hasMessageContaining(...)`。
- 切片测试：`@WebMvcTest` 测 controller 映射与校验，`@DataJpaTest` 测查询；全量 `@SpringBootTest` 只留给关键集成路径。
- 真实数据库语义（唯一约束、锁、方言 SQL）用 Testcontainers 验证，内存库不能代表生产行为。
- 多输入用 `@ParameterizedTest`；不用 `Thread.sleep` 等异步结果，用 Awaitility 或可控时钟。
- 每个缺陷修复先写失败测试再修；`mvn test` / `./gradlew test` 全绿才算完成。

## 9. 命名与格式

- 项目已有格式化或静态检查配置（Spotless、google-java-format、Checkstyle）时提交前运行并保持通过；没有时遵循 Google Java Style 的常见约定，不为此新增插件。
- 类型 `UpperCamelCase`，方法和变量 `lowerCamelCase`，常量 `UPPER_SNAKE_CASE`，包名全小写、无下划线。类型用名词，方法用动词短语，布尔用 `is`/`has`/`can` 前缀；不用拼音、自造缩写和单字母名（循环下标除外）。
- 角色后缀全项目一致：`XxxController`、`XxxService`、`XxxRepository`、`XxxClient`、`XxxRequest`/`XxxResponse`、`XxxException`。
- REST 路径用复数名词和 kebab-case（`/api/v1/solve-tasks/{taskId}`），动作由 HTTP 方法表达；JSON 字段 camelCase，与产品词表同名。
- 4 空格缩进，行宽约 100；不用通配符 import；一个文件一个顶层类型。
- 成员顺序：常量 → 字段 → 构造器 → public 方法 → private 方法。
- 魔法数字和字符串提为命名常量或枚举；限额、超时、重试次数等可调值进配置。
- 方法单一职责：超过约 50 行或 4 个以上参数时拆分或改用参数对象；嵌套超过 3 层时用卫语句提前返回。

## 10. 注释与文档

- 每个包有 `package-info.java`，一句话说明职责和边界（放什么、不放什么）。
- public 类写 Javadoc：它代表什么、在哪条用户路径上被谁调用、是否线程安全。
- public 方法写 Javadoc：做什么、`@param` 的约束、`@return` 的含义、`@throws` 的触发条件；简单访问器和 record 组件除外。
- 幂等、重试、并发、状态流转和业务特判处写行内注释，说明为什么这样做、保护什么不变量。
- 注释随代码同步修改；不保留注释掉的代码；`TODO` 写明原因和任务 ID；不写作者、日期（Git 已记录），不复述代码。

## 11. 完成前自检

- [ ] 无字段注入、无吞异常、无裸 `Optional.get()`、无事务内远程调用。
- [ ] 写接口幂等且有唯一约束兜底；并发冲突有明确错误码。
- [ ] 命名、格式符合第 9 节；无通配符 import、无魔法值；项目格式化/静态检查通过。
- [ ] 新增包有 `package-info.java`，public 类型和方法有 Javadoc，README 代码地图已更新。
- [ ] 新增/修改行为有接口缝测试，`mvn verify` / `./gradlew build` 通过且无新增编译警告。
