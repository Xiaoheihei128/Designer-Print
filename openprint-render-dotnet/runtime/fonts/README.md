# 字体基线（OFL-1.1）

本目录只保留清单与许可证，**不包含字体二进制**。复现 Gate B–F 时按 `manifest.json` 下载 Noto CJK 对应文件放到本目录，文件名必须与清单一致：

- `NotoSansCJKsc-Regular.otf`
- `NotoSansCJKsc-Bold.otf`
- `NotoSerifCJKsc-Regular.otf`
- `NotoSerifCJKsc-Bold.otf`

来源：<https://github.com/notofonts/noto-cjk>（Serif/OTF/SimplifiedChinese、Sans/OTF/SimplifiedChinese）。

下载后校验 `manifest.json` 中每个文件的 `sha256` 与 `bytes`；不一致时不得启动或复现（fail closed）。

许可证：[LICENSE.txt](LICENSE.txt)。
