# CIMC Studio 0.11.0 串口协议验收

## 报文编解码

`node --test tests/serial_protocols.test.cjs` 通过 12 项。校赛资料第 4～5 页的 19 条示例含 16 个不同报文，分别核对设备 ID、整帧长度、协议版本、两种字节顺序、单精度数值和 CRC。Modbus RTU 覆盖 01、02、03、04、05、06、0F、10，包括地址上限、广播读写、数量限制、线圈位序、异常码和校验失败。另测日志分片、连续多帧及错误后的重新同步。[Modbus 规范](https://www.modbus.org/modbus-specifications)

## 浏览器与固件

运行本机源码服务后，在 Windows Edge 执行 `tests/serial_protocol_ui_smoke.py`。内置示例通过 USART0 对校赛报文、明文和 Modbus RTU 请求逐字节返回 ACK。非法浮点参数未触发发送，切换协议后原始输入草稿仍在，最大多寄存器写入预览在 390 和 1280 像素宽度下均无横向溢出。串口分行、原始 HEX 和导出回归通过。

另在 V1 运行独立编译的 Cortex-M4 测试固件，串口实际路径为 CH340 → USART0。错误 CRC 请求被固件拒绝。读设备 ID 请求 `AA55FFFF41000C01EE1F55AA` 收到 `AA55000102000F0141120A2D5D55AA`，界面显示设备 ID `0x120A`。读保持寄存器请求 `010300000001840A` 读回 `0x0A34`。两个回复都含换行字节，工作台重组分片并显示 CRC 正确。该结果来自仿真环境。

## 发行验收

2026-12-12，Windows 本地 Python 测试共 278 项，268 项通过，10 项按平台跳过。Edge 工作台逐条发送 9 个校赛二进制命令、8 个明文命令和 8 个 Modbus RTU 功能码，串口收到的 25 组字节都与预期一致。V2 原有 Bootloader、App 和升级协议回归通过。

- [双平台构建与安装测试](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/48977072192) 对应源码 `75d15024bd3d4528770d9c799b4a2b4192c3c082`。同批 Windows 安装版、便携版、HTML 本地包均完成复测。Ubuntu WSL2 复核了 DEB 与便携包的引擎及网页文件一致性，运行了串口测试固件、DEMO1、PROJECT1 和 V2 启动回归。
- 旧版 0.10.3 首次匿名检查更新遇到 GitHub 限流。改用已登录的 GitHub CLI 读取公开版本列表后，使用原安装包所附的 0.10.3 源码和界面完成下载、SHA-256 校验、安装并重启。注册版本与启动后的工作台均为 0.11.0。安装后在 V1、V2 仿真中复测上述 Cortex-M4 固件，两种板型均正确读回设备 ID 和保持寄存器值，错误 CRC 请求均被拒绝。
- [发行公告](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v0.11.0) 的 5 个分发文件与构建记录、公开校验清单一致。[Packages 验收](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/48979413866) 重新拉取并校验两个平台的软件包，随后清理了 0.10.3 的 6 个发行附件及 2 个软件包版本，见[远端清理记录](releases/cleanup-v0.11.0.json)。本地已复核移除 15 项旧分发文件或目录和 2 个空缓存目录，保留验收日志。
