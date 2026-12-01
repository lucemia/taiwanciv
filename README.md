# taiwanciv：用文明的語彙看臺灣的真實資料

**▶ 線上玩：[地圖 Atlas](https://lucemia.github.io/taiwanciv/) ・ [選戰兵棋](https://lucemia.github.io/taiwanciv/game.html)**（手機也可以）

把臺灣 22 縣市、368 鄉鎮市區的政府開放資料，畫成策略遊戲式的六角格地圖：人口、所得、產業、土地覆蓋都能用「透鏡」上色，
點城市看 City View（產業區 District、勞動力），放大到鄉鎮市區看區界、區名與各區數值。

**這是資料視覺化，不是遊戲。** 金幣 Gold、產業區 District 這些文明語彙只是閱讀資料的比喻，不是模擬，也不是因果模型。

![全臺灣：縣市、城市旗幟與全國產出](docs/images/taiwan-home.jpg)
![放大到鄉鎮市區，開所得中位數透鏡：每區整塊上色，區界與區名、數值](docs/images/taiwan-towns-income.jpg)

## 原作與署名

- 原作：Andrej Karpathy 的 [usaciv](https://karpathy.ai/usaciv)（[原始碼](https://karpathy.ai/usaciv/usaciv-source.zip)，MIT）。
- 引擎：[EarthCiv](https://github.com/earthciv/earthciv)（MIT，源自 usaciv 的多國版本，本 repo 以 commit `2f43960` 為基礎）。
  EarthCiv 原 README 保留在 [docs/EARTHCIV_README.md](docs/EARTHCIV_README.md)。
- 鄉鎮界線 TopoJSON：[taiwan-atlas](https://github.com/dkaoster/taiwan-atlas)（Daniel Kao，MIT）。
- 本 repo 加上的部分：臺灣版資料管線（`pipeline/taiwan*.py`）、繁體中文介面（`web/js/i18n-zh*.js`）、中文與鄉鎮搜尋、
  鄉鎮市區圖層（`web/js/ext/towns/`）。只保留臺灣版：其他國家版本的資料、世界地圖與部署設定已移除。
- 授權：程式碼 MIT（見 [LICENSE](LICENSE)，保留 usaciv 與 EarthCiv 的版權聲明）。資料依各自來源授權，見下表。

## 本機執行

只需要 [uv](https://docs.astral.sh/uv/) 與 Python 3.13。產生好的資料（`web/data/tw/`）已在 repo 裡，直接起靜態 server 即可：

```bash
python3 -m http.server 8766 -d web      # 打開 http://127.0.0.1:8766/
```

從原始資料重建（原始檔不進 repo，由 pipeline 下載到 `data/raw/taiwan/`，並記錄 URL 與取得時間）：

```bash
uv run python -m pipeline.taiwan_fetch          # 下載原始資料
uv run --group build python -m pipeline.taiwan  # 產生 web/data/tw/*.json
uv run python -m pipeline.taiwan_election        # 中選會開票結果 → web/data/tw/election.json
```

操作：拖曳平移、滾輪或兩指縮放；`/` 搜尋城市、縣市、鄉鎮市區；底部切換透鏡；右上「百科」看每個數字的來源與檔案雜湊。

## 選戰兵棋（遊戲模式，`web/game.html`）

**依中選會開票結果劃分，純屬遊戲。** 地圖右上「選戰兵棋」進入，atlas 模式不受影響。

- 每個鄉鎮市區歸給 2026-11-28 直轄市長／縣市長選舉在該區**得票最多的候選人**（例：臺北市 12 區分屬蔣萬安軍 10 區、沈伯洋軍 2 區）；
  兵力＝該候選人在該區得票 ÷ 1,000（無條件進位，至少 1）。可切換「依政黨合併」（無黨籍及未經政黨推薦者合為一軍）。
- 回合制：回合開始依區數增援到前線，點自己的區再點相鄰敵區進攻（亂數有種子，可重玩）；其他各軍由電腦操作。
  離島以海路相連。統一全部區勝利、失去所有區敗北，或第 40 回合依區數排名。完整規則在遊戲內「遊戲說明」。
- 顏色用與政黨慣用色無關的中性配色，相鄰的軍不同色：避免顏色暗示立場，也讓同黨不同縣市的候選人分得開。
- 不參與遊戲：鹽埕區、新興區、永和區、中區（面積小於一格、沒有格子）。只用真實開票數字，不對任何候選人或政黨做評價。

![選戰兵棋：選軍畫面](docs/images/election-setup.jpg)

## 資料來源與授權

| 資料 | 提供機關 | 資料年份 | 授權 | 用在 |
|---|---|---|---|---|
| [鄉鎮市區界線（TWD97經緯度）](https://data.gov.tw/dataset/7441)，經 taiwan-atlas 轉 TopoJSON | 內政部國土測繪中心 | taiwan-atlas 2021.9.20 版 | 政府資料開放授權條款－第1版；taiwan-atlas 程式 MIT | 縣市、鄉鎮界線與面積 |
| [村里戶數、單一年齡人口（新增區域代碼）](https://data.gov.tw/dataset/77132) | 內政部戶政司 | 民國115年10月；成長基期 109年12月 | 政府資料開放授權條款－第1版 | 人口、人口變化、年齡結構 |
| [綜稅綜合所得總額全國各縣市鄉鎮村里統計分析表](https://data.gov.tw/dataset/103066) | 財政部財政資訊中心 | 112年度（2023 年所得） | 政府資料開放授權條款－第1版 | 所得中位數、平均數 |
| [110年工業及服務業普查](https://data.gov.tw/dataset/10905)（地區別統計表、綜合報告表36） | 行政院主計總處 | 110年底（2021） | 政府資料開放授權條款－第1版 | 金幣（生產總額）、各行業從業員工、產業區 |
| [人力資源調查縣市別失業率](https://data.gov.tw/dataset/6640) | 行政院主計總處 | 2025 年平均 | 政府資料開放授權條款－第1版 | 縣市失業率 |
| [選舉資料庫](https://db.cec.gov.tw/)（[data.gov.tw/dataset/13119](https://data.gov.tw/dataset/13119)）：115年直轄市長選舉、115年縣市長選舉 鄉鎮市區開票結果 | 中央選舉委員會 | 2026-11-28 投票 | 政府資料開放授權條款－第1版 | 選戰兵棋的初始版圖與兵力 |
| [Sentinel-2 10m Land Use/Land Cover](https://livingatlas.arcgis.com/landcover/) | Esri, Impact Observatory, Microsoft | 最新年度圖層 | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) | 地形底圖的土地覆蓋、森林與建成區比例 |
| [ETOPO1 Global Relief Model](https://www.ncei.noaa.gov/products/etopo-global-relief-model)（經 ERDDAP） | NOAA National Centers for Environmental Information | ETOPO1（1 弧分） | 美國政府著作，公有領域 | 高度、起伏、水深 |
| [Natural Earth](https://www.naturalearthdata.com/) admin 0 countries | Natural Earth | v5.1.2 | 公有領域 | 金門、馬祖對岸陸地輪廓 |

**出處標示**（依政府資料開放授權條款－第1版）：本專案使用內政部、內政部國土測繪中心、內政部戶政司、財政部財政資訊中心、
行政院主計總處、中央選舉委員會提供之開放資料，依「[政府資料開放授權條款－第1版](https://data.gov.tw/license)」使用；資料經加總、
換算與轉換成地圖格式，不代表提供機關立場。

**Esri Land Cover**：Karra, K., Kontgis, C., et al., "Global land use/land cover with Sentinel-2 and deep learning,"
IGARSS 2021. © Esri, Impact Observatory, Microsoft，CC BY 4.0；本專案只使用由它取樣算出的每格覆蓋類別與比例。

**ETOPO1**：Amante, C. and B.W. Eakins, ETOPO1 1 Arc-Minute Global Relief Model, NOAA Technical Memorandum NESDIS
NGDC-24, 2009. doi:10.7289/V5C8276M.

每個原始檔的 URL、取得時間、SHA-256 記在 `web/data/tw/sources.json`（App 內「百科 → 資料來源」）。

## 口徑（請先讀）

- **金幣 Gold＝工商普查「全年生產總額」，不是 GDP。** 臺灣沒有官方縣市 GDP；生產總額含中間投入，數字比 GDP 大，
  而且不含農林漁牧業與公共行政。按場所所在地計。
- **生產力 Production／科學 Science／文化 Culture＝工商普查年底從業員工，按工作地**（原作 usaciv 是按居住地）：
  生產力＝製造＋營建；科學＝資訊通訊＋專業科學技術服務；文化＝藝術娛樂休閒。教育業只含幼兒園、補習班等，不含各級學校。
- **糧食 Food 留空**：工商普查不含農業，沒有用其他數字代替。
- **(D) 保密值與未公布的行業表一律留空**，不推估。
- **所得**是綜所稅申報（含核定）每納稅單位的綜合所得總額，不是家戶可支配所得，也不含免申報者。中位數只有鄉鎮層級。
- **人口**是戶籍登記人口，不是常住人口。
- **城市**用行政規則：6 直轄市與基隆、新竹、嘉義市各算一整座；各縣的縣治與 10 萬人以上鄉鎮市各算一座。所以「臺中」包含山區。
- **六角格半徑 1.5 km**；每格 7 點取樣決定屬於哪個鄉鎮和土地覆蓋類別。底圖的房子、森林、農田是依多數決類別畫的示意圖，
  不代表實際的建築密度或位置。
- 沒有河流、房價、交通、能源、奇觀（Wonders）。詳細規則與缺漏見 [docs/TAIWAN.md](docs/TAIWAN.md)。

## English

**taiwanciv** draws Taiwan's 22 counties/cities and 368 townships as a strategy-game-style hex map built from public
government data. It is a data visualizer, not a game. It is a fork of [EarthCiv](https://github.com/earthciv/earthciv),
itself built on Andrej Karpathy's [usaciv](https://karpathy.ai/usaciv) (both MIT); township boundaries come via
[taiwan-atlas](https://github.com/dkaoster/taiwan-atlas) (MIT). Data: Ministry of the Interior (boundaries; household
registration population, Oct 2026), Fiscal Information Agency (income-tax income by township, tax year 2023), DGBAS
(2021 Industry and Service Census; county unemployment 2025), all under the Open Government Data License v1.0;
Esri/Impact Observatory/Microsoft Sentinel-2 land cover (CC BY 4.0); NOAA ETOPO1 and Natural Earth (public domain).
Note that **Gold is census gross output, not GDP**, and worker yields are counted by workplace. Play it at <https://lucemia.github.io/taiwanciv/> (atlas) and
<https://lucemia.github.io/taiwanciv/game.html> (the election war game), or run it with `python3 -m http.server 8766 -d web`. The code is MIT; the data stays under its sources' licences.
