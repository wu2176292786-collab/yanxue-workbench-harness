# 图像工作台 · 本地试验台

在没有 Harness、没有生图通道的电脑上点一遍物料模式的界面。物料库、表单、物料清单和研学后端都是真的；
只有生图插件是假的：点「生成」不出图、不扣积分，中间一栏显示本来要发给生图模型的提示词和比例。

```sh
# 1) 起一个只给试验台用的研学后端（临时数据目录，别占用 8896）
cd study-mock/server
NODE_ENV=development TENANT_AUTH_MODE=off YX_LOCAL_TRUST_BROWSER=1 \
  PORT=8897 YX_DATA_DIR="$(mktemp -d)" ./node_modules/.bin/tsx src/index.ts   # 前三个变量：本机没有实例代理，界面请求算用户

# 2) 建一个项目（试验台把最新的项目当作当前项目）
curl -s -X POST http://127.0.0.1:8897/api/projects -H 'content-type: application/json' \
  -d '{"name":"湿地观鸟自然探索研学营","school":"阳光实验小学","theme":"湿地生态与候鸟观察","activityDate":"2027年4月12日","location":"崇明东滩湿地公园","audience":"小学四年级","headcount":120}'

# 3) 起试验台
cd plugins/study-material-design
node dev/studio-bench/server.mjs --backend http://127.0.0.1:8897 --port 5199
```

打开 http://127.0.0.1:5199 。要模拟助手往清单里加物料，给后端的请求带上 `x-yx-actor: agent`：

```sh
curl -s -X POST http://127.0.0.1:8897/api/projects/<项目编号>/studio/sheet/items \
  -H 'content-type: application/json' -H 'x-yx-actor: agent' -d '{"items":[{"materialId":"banner"}]}'
```

回到试验台窗口（窗口重新获得焦点时会重读清单），这一行显示「待确认 · 助手提议」。

试验台不代表真实工作台的全部：画布、历史记录、积分和真实出图都不在这里。
