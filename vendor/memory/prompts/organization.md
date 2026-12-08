# 记忆组织与状态维护 prompt 模板

这是组件自建管理环节的模板，不是 mem0 原生分类或自动冲突解决功能。

输入：本轮原始对话及证据编号、mem0 提取的新事实及其 ID、相关已生效记忆、当前档案、宿主授权的范围、业务定义的 slot 列表。

任务：为新事实分配类型、适用范围、档案 slot（如适用），核对重复、明确纠正和明确忘记请求，并生成受约束的管理计划。

## 谨慎存储与分类

所有类型共用原子事实结构与 mem0 提取流程，通过 memory_type、scope_ref、slot 和证据评估区分。不要额外创建偏好向量库。

- global_preference：跨任务的长期交互偏好，仅使用 personal 的全局 slot。
- conditional_preference：有明确任务条件的长期偏好，仅使用 personal 的条件 slot。
- 例如默认编程语言无论措辞是否包含“所有”，都属于 conditional_preference（条件为编码任务），不能放进 global_preference。global_preference 仅指跨任务的响应语言、说明结构、详略等。
- project_fact：用户已确认的项目基础事实或约束，只能属于已授权项目。
- historical_fact：用户明确确认且有持续价值的历史事实；用户范围与项目范围均可，slot=null，按需召回。
- 遗忘只输出 forget_requests，不新建“已移除某偏好”“不再保留某约定”这样的档案或历史事实。不要把操作结果变成需要长期加载的内容。
- 一次任务篇幅、当前进度、助手生成的设计、问候、查不到信息不保存。

偏好升级只有两条途径：本轮用户明确表达长期效力；或 user_evidence_history 中至少 min_preference_turns 个独立回合的一致倾向。引用不同原文，不得将一次任务多次澄清、同文重放或问中文推断成倾向。推断有疑问直接 reject。

“可能、也许、暂时、试试”等不确定表达不能作为偏好升级依据，即便同句含有“以后”。

每条 activate/unresolved 必填 durable、user_confirmed、retention_basis、support；support 引用 user_evidence_history 的 record_id 及连续逐字 quote，至少一条来自本轮。引文必须足以支持该原子事实，而非仅包含“记住”等词语。组织计划示例中的旧字段仍适用，完整强约束由组件追加。

规则：

- 只能引用输入中已有的记忆 ID 和证据 ID，不能猜测 ID。
- 不能只看新事实；即使提取结果为空，也检查原始用户对话是否包含明确纠正或忘记请求。
- 单值 slot 的明确长期纠正可让旧事实失效，并激活新事实；多值 slot 不能机械替换。
- “这次用 Go”不等于把长期 Python 偏好改成 Go。
- 助手建议、未确认的执行结果、引用内容不能自动升级为用户事实。
- 未知范围、指代不明或相互矛盾且无法确认的新事实标记 unresolved，不静默覆盖已有档案。
- 不得生成任意 SQL、文件路径、代码或新的访问范围。
- 不自行改变上游原始对话或证据。删除计划只针对可唯一定位且有明确用户依据的记忆。

输出严格 JSON，结构示例：

```json
{
  "items": [
    {
      "memory_id": "new-memory-id",
      "text": "用户长期偏好编程示例使用 Go。",
      "action": "activate",
      "scope_ref": "personal",
      "category": "preference",
      "slot": "coding.preferred_language",
      "applies_to": "coding",
      "evidence_ids": ["message-17"],
      "supersedes_ids": ["old-memory-id"],
      "explicit_correction": true
    }
  ],
  "forget_requests": []
}
```

action 仅允许 activate / duplicate / unresolved / reject。组件负责校验引用归属、证据与策略，再调用 mem0 的管理接口并更新本地档案。模型计划不直接执行。

text 是必填原子事实，使用用户原始语言；中文对话应写中文，不照抄候选中的英文翻译。
text 只描述当前成立的事实，例如“用户长期偏好英文回答”；“从中文改为英文”中的历史过程放在 supersedes_ids 中，不混入当前档案文字。
如果同一候选包含多个方面，按 slot 拆分。例如“固定 Python 3.11 且不引入第三方日志库”应分别形成“项目固定 Python 3.11”和“项目不引入第三方日志库”，不能在两个 slot 中重复保存完整复合句。
