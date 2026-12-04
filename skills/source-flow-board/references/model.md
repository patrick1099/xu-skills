# 白板数据

模型是 UTF-8 JSON，项目只维护模型和源码，页面模板随 Skill 维护。完整可执行例见 [board.json](../examples/board.json)。

| 位置 | 字段与含义 |
|---|---|
| 根 | `title` 为白板名，`root` 为首页图 ID，`graphs` 是图数组。 |
| 图 | `id,title,entry,nodes,edges` 必填。`description` 交代模块职责、范围及有效配置。`parent` 指目录树父图。目录归属与调用关系独立，同一图可被不同模块调用。 |
| 节点 | `id,label,kind` 必填。图 ID 全局唯一，节点 ID 在所在图唯一，可用字母、数字、下划线、点和连字符。`detail` 可补判断依据或处理结果。 |
| 种类 | `start` 每图一个，ID 与 entry 一致；`end` 每个实质不同的结果一个。`step` 是动作，`decision` 是有条件的分支，`call` 是可原位展开的同步调用，`link` 是单独打开另一张图的导航块。call 和 link 通过 `target` 指向图 ID。 |
| 普通边 | `{"from":"read","to":"dispatch","label":"已就绪"}`。判断的每条出边都写条件。函数内部循环可画回边，等待下轮、阻塞或终止处可画成有业务含义的结束点。 |
| 调用返回 | 调用节点的每条出边另带 `exit`，值是目标子图某个结束点 ID。每个结束点恰好映射一次，多个出口可回到同一节点。若调用方随后还有独立判断，先回到该判断，再分支。 |
| 源码 | `source: {"file":"src/button.c","line":42}`，行号从 1 起，文件路径相对源码根。执行步骤、判断及调用均需绑定；架构导航与起止圆点按需绑定。源文件和行号由构建器检查，并注入当前工程的 VS Code 文件链接。 |
| 边界关系 | 起止节点可给 `relations: [{"label":"下个采样周期读取标记","graph":"sample","node":"read"}]`，node 可省。用于说明异步交接、外部触发等显式来源和去向。同步调用的来去向由调用格及其返回边推导。 |

**一次调用有两个结果。** 例如调用格 `send` 的目标图有结束点 `ok` 和 `busy`，以下两条边都归这一个调用点。换一个调用方，要按它自己的后续代码另填。

```json
[
  {"from":"send","exit":"ok","to":"clear","label":"已发出"},
  {"from":"send","exit":"busy","to":"retain","label":"缓冲区忙"}
]
```

首页架构用 link 导航至各层；多入口主视图可用 relations 标明独立触发。当前数据格式表达静态可能路径。对运行时才能确定的回调目标，记录注册点和选择条件，可证明具体目标时才使用 call。真实递归无需复制定义，读者每次按具体调用实例展开一层。

## 模块分层首页

新白板以 `overview` 为首页，构建传 `--require-overview`。不带此开关时也能读取只有流程图的旧数据。先以架构图约定首页范围，然后再决定哪些模块在本次展开。层的顺序、职责和模块归属应有源码或设计依据。只有一条业务链的工程样例也要先交代这条链跨哪些层。

```json
{"title":"采样程序","layers":[
  {"title":"应用层","modules":[{"title":"按键判型","description":"周期采样并分派长短按回调。","target":"tick"}]},
  {"title":"输入层","modules":[{"title":"边沿登记","description":"记录变化时刻，通知采样任务。","target":"gpio"}]}
]}
```

将上例放进根对象的 `overview` 字段。每层可补 `description` 和层间关系 `connection`。模块可在 `links` 中列出若干 `{"label":"子功能","target":"图ID"}`。根图可以只含 `id,title,nodes:[],edges:[]`，由分层首页提供实际入口。模块卡的排列表示职责归属，层间箭头只绘制有依据的关系。可选的层字段 layout 接受 standard（常规模块卡）、compact（紧凑模块块）或 separate（独立工程强调层），默认为 standard。

复用已有的可信独立 HTML 时，模块或其子入口用 `href:"board.html#route"` 代替 `target`，构建时显式传入 `--reference "board.html=path/to/board.html"`。生成文件内置参考页，可独立打开。对引用的哈希路由逐项检查：点击后应出现对应模块、返回后应回到首页；别名和文件存在只能证明装配成功。
