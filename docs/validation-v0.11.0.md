# CIMC Studio 0.11.0 串口协议验收

## 报文编解码

`node --test tests/serial_protocols.test.cjs` 通过 12 项。校赛资料第 4～5 页的 19 条示例含 16 个不同报文，分别核对设备 ID、整帧长度、协议版本、两种字节顺序、单精度数值和 CRC。Modbus RTU 覆盖 01、02、03、04、05、06、0F、10，包括地址上限、广播读写、数量限制、线圈位序、异常码和校验失败。另测日志分片、连续多帧及错误后的重新同步。[Modbus 规范](https://www.modbus.org/modbus-specifications)

## 浏览器与固件

运行本机源码服务后，在 Windows Edge 执行 `tests/serial_protocol_ui_smoke.py`。内置示例通过 USART0 对校赛报文、明文和 Modbus RTU 请求逐字节返回 ACK。非法浮点参数未触发发送，切换协议后原始输入草稿仍在，最大多寄存器写入预览在 390 和 1280 像素宽度下均无横向溢出。串口分行、原始 HEX 和导出回归通过。

另在 V1 运行独立编译的 Cortex-M4 测试固件，串口实际路径为 CH340 → USART0。错误 CRC 请求被固件拒绝。读设备 ID 请求 `AA55FFFF41000C01EE1F55AA` 收到 `AA55000102000F0141120A2D5D55AA`，界面显示设备 ID `0x120A`。读保持寄存器请求 `010300000001840A` 读回 `0x0A34`。两个回复都含换行字节，工作台重组分片并显示 CRC 正确。该结果来自仿真环境。
