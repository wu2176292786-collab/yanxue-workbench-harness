# 研学物料尺寸与材质速查表（P14）

> 调研日期：2026-12-03 ｜ 用途：校准 `study-mock/server/src/materials.ts` 的印刷规格与模板中心提示词。
>
> **口径说明**
> - 尺寸单位统一为 **mm**，写成 `宽 × 高`；竖版默认高 > 宽。
> - `出血` 指**每边**需要多留的印刷余量；成品尺寸 + 2×出血 = 完稿尺寸。
> - 小批量胶印/数码印刷常用 **3mm** 出血；大幅面喷绘常用 **5–10mm**；需要折边/打扣/包边的布类条幅旗帜，四周要留 **15–50mm** 工艺余量（这部分不是“出血”，但必须画进画面）。
> - “行业标准”在物料印刷里大多是**印刷厂惯例**，不是国标；下表标注了来源，实际下单仍应与印厂确认。

## 一、15 类物料速查

| # | 物料 | 系统 id | 推荐成品尺寸 (mm) | 出血/工艺余量（每边） | 常用材质 | 关键注意点 |
|---|---|---|---|---|---|---|
| 1 | 研学条幅 | `banner` | 4000 × 1000（4:1）；更常见的活动规格是 6000 × 800 | 30mm（折边+打扣）；仅写真画面 3–5mm | PVC 防水布、涤纶/牛津布、网布 | 文字避开上下折边与打扣区；6m 长建议加中缝/加固 |
| 2 | 宣传海报 | `poster` | 600 × 900（2:3）；也常用 A3 / A2 | 3mm | 157–250g 铜版纸/哑粉纸 | 300dpi、CMYK、文字转曲；重要信息内缩 3–5mm |
| 3 | 活动背景板 | `backdrop` | 6000 × 3000（2:1）；8m 舞台用 8000 × 3000 | 100mm（画面四周各 10cm） | 黑白布（夹黑布）、刀刮布、写真布、PVC 软膜 | 下部 1/3 常被人物/舞台设备遮挡；室内 72–100dpi，近看区 100dpi+ |
| 4 | 队旗 / 营旗 | `flag` | 1500 × 1000（3:2）；少先队大队旗国标为 1200 × 900 | 15mm（包边/缝份） | 涤纶绸/仿丝绸 65–110g/㎡；大尺寸旗纱 115–135g/㎡ | 靠旗杆一侧留净色边；热升华印花色彩更饱和 |
| 5 | 手举牌 | `sign` | 400 × 300（4:3）；合影常用 40cm 档，远距离用 60cm | 3mm | 5mm KT板（轻）、PVC板/亚克力（耐用） | 下缘留手持区；户外避免普通 KT 板受潮变形 |
| 6 | 胸牌 / 工作证 | `badge` | 90 × 120（3:4）；标准银行卡尺寸为 85.6 × 54 | 3mm | PVC 0.76mm、250–300g 白卡/铜版纸 + 卡套 | 挂绳孔/卡套边会遮字，四周留安全边距；挂绳常用 15mm 涤纶 |
| 7 | 研学手册 | `handbook` | 148 × 210（A5，1:1.414）；内容多时用 A4 210 × 297 | 3mm | 封面 200–250g 铜版/象牙卡，内页 128–157g 雪铜/双胶 | 骑马钉页数须为 4 的倍数；内页选哑光更利于书写 |
| 8 | 研学证书 | `certificate` | 297 × 210（A4 横版，1.414:1） | 3mm | 250g 铜版纸、260g 珠光纸、加厚卡纸 200–300g | 横版要与证书壳内径一致；烫金/UV 需另留工艺文件 |
| 9 | 分队手环 | `wristband` | 硅胶：202 × 25（成人，8:1）；织唛：350 × 15 | 2mm（硅胶印刷搭接）；织唛留 10mm 缝份 | 食品级硅胶；涤纶/尼龙织带、仿棉/纯棉 | 展开图案两端会被搭接/扣件遮挡；详见下节 |
| 10 | 结营奖状 | `award` | 297 × 210（A4 横版） | 3mm | 250–300g 铜版/白卡、珠光纸 | 与证书同规格，可共用证书壳；奖项名称留足字宽 |
| 11 | 桌牌 / 座签 | `tent-card` | 200 × 100（2:1，成品）；三角折叠成品高约 70 | 3mm | 250–300g 铜版纸 + 哑膜；或 200g 纸插亚克力座 | 双面内容方向相反；折叠款展开约 A4（210 × 297） |
| 12 | 行程单 | `itinerary` | 210 × 297（A4 竖版，1:1.414） | 3mm | 80–157g 双胶纸/哑粉纸 | 以文字表格为主，留白比装饰重要；可双面打印 |
| 13 | 打卡任务卡 | `checkin` | 100 × 140（5:7） | 3mm | 250–300g 白卡/瑞典白卡 + 哑膜 | 要经得起盖章/打孔；儿童使用建议圆角 |
| 14 | 易拉宝 | `rollup` | 800 × 2000（2:5）；可视画面常按 780 × 2000 | 10mm 出血；上下再加 30–50mm 卷入/夹头余量 | PP 合成纸、相纸、防卷曲胶片 | 底部 15cm 被底座遮挡；文字避开上下夹条 3–5cm |
| 15 | 朋友圈海报 | `social` | 1080 × 1920 px ≈ 91.4 × 162.6mm（9:16） | 0（纯数字） | 数字图片，sRGB | 上下各留约 10% 安全区；文件建议 ≤2MB、72–150ppi |

## 二、重点：分队手环（`wristband`）

### 2.1 硅胶手环（最常用，适合研学分队）

| 项目 | 常见规格 | 说明 |
|---|---|---|
| 成人周长 | **202mm**（也有 210mm） | 202mm 是最通用的成人闭合内周长 |
| 青少年 | 180mm | 初中/高中低年级 |
| 儿童 | 150mm | 小学低年级/亲子团 |
| 宽度 | 12mm（常规）、19mm（宽版）、**25mm（超宽）** | 25mm 展示面积最大，适合印队名+口号 |
| 厚度 | 2mm | 常规 |
| 展开印刷长度 | 约 202mm（闭合周长） | 设计按“展开长条”做，两端会被搭接/模具遮挡 |

**工艺**：凹刻填色（debossed + color fill）、凸刻（embossed）、丝印、热转印、激光雕刻；可做夜光、温变、双色/分段色。食品级/医疗级硅胶，常见认证 FDA / LFGB / CE / RoHS / EN71-3。
**起订/交期**：丝印/凹刻常见 500 条起，特种工艺 1000 条起；打样 3–7 天，大货 7–18 天。

### 2.2 织唛 / 织带手环（更轻、更适合一次性分组）

| 项目 | 常见规格 | 说明 |
|---|---|---|
| 宽度 | **10–20mm**，15mm 最通用 | 20mm LOGO 展示面积更大 |
| 长度 | **160–350mm**；成人 350mm，儿童 250–300mm | 一次性款配铝扣/塑料扣，单向拉紧 |
| 工艺 | 电脑提花（织唛）、丝印、热转印 | 提花耐磨、双面可读，无需另印 |
| 材质 | 涤纶、尼龙、仿棉、纯棉、TC 混纺 | OEKO-TEX Standard 100 常见 |

**系统取值**：分队手环按 **202 × 25mm（8:1）** 建模，`bleedMm = 2`，安全区取画面中部 40% 宽（两端留给搭接/扣件）。如果换成织唛手环，尺寸改为 **350 × 15mm**，系统仍可按 8:1 附近的长条比例生成主视觉，再按实际宽度重排。

**设计建议**
- 手环是**远看识别**物料：只放「队名 + 一句口号 + 日期」三件事，字号尽量大。
- 主色按分队色（红/蓝/黄/绿）区分；避免细线和渐变，硅胶凹刻会糊。
- 两端各留 15–20mm 净色区，避免文字被搭接处遮住。
- 若要做姓名/编号，建议留白位后道热转印，不要直接生成小字。

## 三、来源

### 分队手环
- Magicprint《Custom silicone bracelets》— 成人 202×12×2、青少年 180、儿童 150、宽版 19/25mm：https://magic-print.com/en/personalized-advertising-wristband-badge/silicone-bracelet
- Made-in-China 硅胶手环产品页 — 202×12×2mm 与定制工艺：https://m.made-in-china.com/product/Customized-Logo-Printed-Silicone-Rubber-Wristband-for-Gifts-718568342.html
- CGN 华信《硅胶手环》— 202/180/190/210 周长段与印刷工艺：http://www.cgn.cc/concert/wristband
- Ruixing Gifts《Custom Silicone Wristbands》— 凹刻/凸刻/丝印/热转印与认证：https://ruixinggifts.com/products/custom-silicone-wristbands-wholesale
- 中国制造网 提花织唛手腕带 — 1.5×35cm 规格：https://cn.micstatic.com/gongying/tangjj819-IeuxaUgMHWVF.html
- 东莞兴雅《织唛手腕带》— 宽 10–20mm、长 160–350mm、工艺与起订：https://wap.biz72.com/provide/inm98aly0.html
- 仁美商标《活动手环》— 织带宽度与材质：https://www.satinlabels.com/amp/pd6391796.html

### 条幅 / 背景板 / 易拉宝
- 《横幅尺寸：按摆放位置和观看距离选择》— 高度 0.6/0.8/1.0m、长度 3–6m：https://nhainphat.com/zh/kich-thuoc-banner-vi-tri-khoang-cach-nhin
- 《横幅/条幅的标准宽度与长度详解》：https://www.021yin.com/post/73763.html
- 《印刷出血到底留多少?》— 大幅面/折边打扣 10–50mm：https://www.ybz888.com/newsDetail/35.html
- 《年会背景板设计尺寸怎么定?》— 6m 舞台 6×3m、四周加 10cm 出血：https://giadd.com/?id=1253
- 《易拉宝尺寸全解析》— 80×200 画面、卷轴/夹头余量：https://heyijiapack.com/news/read-194756.html
- 《为什么你的易拉宝尺寸总做错?》— 3–5mm 出血与包边余量：https://heyijiapack.com/news/read-118868.html
- 创客贴《易拉宝的尺寸是多少?》— 可视 78×200cm：https://www.chuangkit.com/blog/pingmiansheji346.html

### 海报 / 证书 / 奖状 / 手册 / 行程单
- 企鹅印刷《出血位 (Bleed) 是什么?》— 3mm 出血、3–5mm 安全区：https://penguinprintinghk.com/b/res/what-is-bleed-printing-artwork-setup-guide
- MyBook《室內無框畫印刷尺寸材質》— 60×90cm 完稿 60.6×90.6cm：https://www.mybook.net.tw/?p=1715
- 台北印刷資訊網 畫冊/書籍 — A5 148×210、A4 210×297、出血每边 2–3mm：https://www.printing.url.tw/book-06.html
- 藍格印刷 A5 騎馬釘 — 出血 21.6×15.4cm / 完成 21×14.8cm，封面 200g 銅西+亮膜：https://ec.blueco.com.tw/Product/Detail/49874?pageCount=4
- 淘寶百科《定制A4荣誉证书内芯》— 200–300g 卡纸：https://bk.taobao.com/k/jiangzhuang_16144/d141dc1edf4c4c45605c55be3abfaa05
- 淘寶百科《优秀毕业生奖状内页》— 250g 铜版/260g 珠光：https://bk.taobao.com/k/jiangzhuang_16144/1d64b85309c677b347c9a54ab881aa1f
- 嘉峪关财政局印刷服务采购 — A4 210×297、80g 双胶纸：https://www.ysbid.com/view/466/D42QR6ABMqitpwL59Y6h.html

### 队旗 / 手举牌 / 胸牌 / 桌牌 / 任务卡 / 朋友圈
- 百度百科《队旗》— GB/T 43600—2023 大队旗 120×90cm、中队旗 80×60cm：https://baike.baidu.com/item/队旗/9898698
- Flash Army 商用旗帜尺寸表 — 含 1500×1000mm 与旗布克重：https://flasharmy.com.ua/en/brigadni-prapori-zsu-ngu-z-emblemoyu
- 淘宝百科《定制手举牌怎么选材质尺寸》— 40/60cm、KT板/PVC：https://bk.taobao.com/k/guanggaopai_9530/734abf8341738db03ab47688c8759677.html
- 京东《定制举牌选购指南》— 40cm 单人/60cm 合影：https://dir.jd.com/guide/jd-geo-guide-ding-zhi-ju-pai-v1
- 百度百科《工牌》— 85.6×54mm（ID-1）标准：https://baike.baidu.com/item/工牌/4910000
- 淘宝百科《工作证件卡套挂绳》— 15mm 涤纶挂绳：https://bk.taobao.com/k/katao_3302/6e21ac80c57b8f89b9a8b09b8310a352.html
- 淘宝百科《三角双面哑膜纸质桌牌》— 200×100mm、250g 铜版+哑膜：https://bk.taobao.com/k/zhuopai_19042/473bcee50f706bceb2654524689562e6
- 高校会议桌签规范 — 200×100mm、200g 铜版：https://sjsb.ccu.edu.cn/info/1112/1100.htm
- Fullbright 白卡纸卡片 — 140×100mm、190–600g：https://fullbrightpackaging.com/kapiandanzhang
- 淘宝百科《闯关卡定制》— 300g 瑞典白卡、圆角：https://bk.taobao.com/k/mingpian_11916/ad48343a53f990374e6f85ac5b709b36
- 图叮AI《9:16 竖版尺寸》— 1080×1920px、sRGB、10% 安全区：https://tudingai.cn/blog/202606/cutout-free-ai-bl-140f83
- 宣传设计《1080×1920竖版海报》— 朋友圈/信息流适配：https://www.xuanchuansheji.cn/poster/581c869b1d38

> 说明：以上为 2025–2026 年公开网页资料，尺寸/工艺会因印厂设备与地区差异而变化；`materials.ts` 取的是“行业最常见的保守值”，下单前请与印厂二次确认。
