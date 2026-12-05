# 实例内真实搜索/抓取最终回答（2026-12-05 06:00 UTC）

会话：`session-65d3798e-a4b0-4e0a-80da-452094a3b643`
实例：`inst_94b04988694f3c5c`（tenant-net `172.32.40.6`）
用户：`searchtest1205e`

工具调用：

- `yx_web_search({"queries":["北京故宫博物院 开放时间"]})` → 200，10 条结果
- `yx_web_fetch({"url":"https://baike.baidu.com/item/故宫"})` → 200，返回百度百科正文

最终回答（节选）：

## 1）搜索到的与故宫相关的标题

1. [导览 - 故宫博物院](https://www.dpm.org.cn/Visit.html?_t=1535396201#1)
2. [參觀_故宮博物院_故宮博物院](https://intl.dpm.org.cn/visit.html?l=tc)
3. [第一次去北京故宫怎么玩？这份深度攻略帮你避开人潮看遍精华](https://m.ly.com/trip/detail/6001554)
4. [导览 - 故宫博物院 - 故宫之旅，即刻起航](https://www.dpm.org.cn/Visit.html%3cbr%3eblock4#1)
5. [故宫博物院完整游玩干货，门票路线避坑全部梳理清楚](https://m.ly.com/trip/detail/6001590)
6. [11月起！北京多个景点开放时间有调整——](https://www.163.com/dy/article/KD7SK4C905340G59.html?spss=adap_pc)
7. [雪景の北京故宮博物院 | Trip.com 北京 - 故宮観光ガイド:600年の紫禁城を巡る旅 一](https://jp.trip.com/moments/detail/beijing-1-140878060#1)
8. [故宮博物院の実用的な観光完全ガイド（交通、美食、宿泊情報含む） | Trip.com 北京](https://jp.trip.com/moments/detail/beijing-1-140234599/)
9. [故宮博物院(紫禁城)](https://jr.visitbeijing.com.cn/attraction/43)
10. [2026乾清門 | 北京景點指南與旅客實拍 | Trip Moments - 北京故宮博物院｜600年紫禁城，第一次去](https://tw.trip.com/moments/poi-gate-of-heavenly-purity-30653716/#6)

## 2）抓取正文开头第一句

> 北京故宫（The Imperial Palace），旧称紫禁城，位于北京市东城区景山前街4号、北京中轴线中心，是明、清两代的皇家宫殿，世界上现存规模最大、保存最完整的木质结构古建筑群之一。

（抓取正文标题/摘要：北京故宫 —— 第一批全国重点文物保护单位、世界文化遗产、中国明清两代的皇家宫殿）
