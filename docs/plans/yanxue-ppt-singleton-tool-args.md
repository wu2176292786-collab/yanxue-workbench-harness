# PPT 精修单项参数：GitHub 调研与本地修复
## 现象与边界
线上 5 轮最终闭环，2 轮首次精修成功。第 1、3、5 轮的参数重试分别为 5、1、6 次。确认工具接到的类型与数组契约不符，未确认线上首次变形的位置；不能据此归因到模型、代理或网关中的某一个。
## 参考
- Hermes Agent #44976：https://github.com/NousResearch/hermes-agent/issues/44976
- MiniMax 官方仓库 #29：https://github.com/MiniMax-AI/MiniMax-M3/issues/29
- SGLang MiniMax-M3 解析器：https://github.com/sgl-project/sglang/blob/main/python/sglang/srt/function_call/minimax_m3.py
## 本地实现
插件入口仅对 updateTexts 和 updateTextStyles 按已知结构恢复数组，支持整个补丁为 JSON 文本。保留现有校验、版本与核对码检查；不推断删除参数，不修复形状含糊或缺字段的改动。
## 验证及下一步
PPT 插件 68 项测试通过、typecheck 和 build 通过；未部署。线上应在仿真工作台用普通操作语言复测，计首次成功，检查 0/1/N 形状、未改其他页和撤销恢复。若要根治共享解析层，在上游响应、宿主解析结果、工具入口对照形状，记录路径和类型，不记录正文。以工具 schema 明确的数组为准；本地 SDK 的通用 json 参数不会为嵌套字段发布数组类型。
