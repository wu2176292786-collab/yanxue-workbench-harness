# Profile 配置基准（防覆盖）

`study-cordis.patch.reference.yml` 是 `dsh-home/profiles/study/cordis.patch.yml` 的基准副本。
`dsh-home/` 不入库，但并行智能体曾多次重写 profile 配置并引入错误（如把 web 搜索
pin 到 deepseek-official 并配错 baseURL，导致 web_search 100% 404）。

规则：
- 修改 `dsh-home/profiles/study/cordis.patch.yml` 前，先对照本基准 diff；
- 改动确认正确后，同步更新本基准；
- **不要** pin `web-search-deepseek` 的 baseURL，**不要**把 searchProvider 设为
  deepseek-official、把 fetchProvider 设为 deepseek-fetch-api（原因见文件内注释）。
