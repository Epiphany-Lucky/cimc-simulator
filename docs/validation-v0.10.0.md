# CIMC Studio 0.10.0 V2 网口验收

示例使用 ARM Compiler 5.06 update 7 编译，HEX 的 SHA-256 为 5c7234a311b4e296e1f62676fed0c68a8148cb637e5a4e0e577ffc175c85beb9。在独立目录重建得到相同摘要。源码和构建步骤见 [网口探针](../firmware/ETHERNET_PROBE.md)。

| 验收项 | 结果 |
| --- | --- |
| 原图与 PHY | V2 的 LAN8720A 使用 MDIO 地址 0。固件经原板 RMII 接线和 PD3 复位读到 PHY 标识 0x0007C0F1，并读取链路状态。 |
| MAC DMA 和中断 | 实际 ARM 固件通过主 SRAM 中的描述符收发。ARP、ICMP、UDP 这组三种交换均产生了接收和发送 IRQ61。回归覆盖两个描述符的循环回绕及非法报文丢弃。 |
| 真实固件回复 | 内置虚拟电脑 192.168.10.1 向板卡 192.168.10.2 发 ARP、Ping 和 UDP。UDP 5000 返回了原始字节，覆盖空数据、中文、NUL 字节和 1472 字节上限。 |
| 工作台 | Edge 以真实引擎验证 Ping、UDP、双向帧字节、清空与导出、网线断开与重接、目标超时、V1 隐藏和 390 像素布局。截图和收发证据在 artifacts/v0100-ethernet-source-mobile.png 及 artifacts/v0100-ethernet-source.json。 |

V2 的原板固定网络保持在原理图定义的引脚。仿真为功能级模型，虚拟链路只在本机内存中处理。真实网络桥接、DHCP、PTP、增强 DMA 描述符、周期和电气时序超出本次验收范围。

在线版本和 SHA-256 清单见 [0.10.0 发行页](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v0.10.0)。
