# CIMC Studio 0.10.0 V2 网口验收

示例使用 ARM Compiler 5.06 update 7 编译。Keil 原始 CRLF HEX 的 SHA-256 为 5c7234a311b4e296e1f62676fed0c68a8148cb637e5a4e0e577ffc175c85beb9，在独立目录重建得到相同摘要。Linux 使用 Git 的 LF 版本，SHA-256 为 b2f55eb4313524e257bf47ac8ff189025e2d74b8be703c80fd8717143684cc42。两种文本均解码为从 0x08000000 开始的 2376 字节，机器码 SHA-256 为 8dd9cdcaacb8b3c22e555dfaa53906fb2b9b888f9c137a462c9244225d253ab2。源码和构建步骤见 [网口探针](../firmware/ETHERNET_PROBE.md)。

| 验收项 | 结果 |
| --- | --- |
| 原图与 PHY | V2 的 LAN8720A 使用 MDIO 地址 0。固件经原板 RMII 接线和 PD3 复位读到 PHY 标识 0x0007C0F1，并读取链路状态。 |
| MAC DMA 和中断 | 实际 ARM 固件通过主 SRAM 中的描述符收发。ARP、ICMP、UDP 这组三种交换均产生了接收和发送 IRQ61。回归覆盖两个描述符的循环回绕及非法报文丢弃。 |
| 真实固件回复 | 内置虚拟电脑 192.168.10.1 向板卡 192.168.10.2 发 ARP、Ping 和 UDP。UDP 5000 返回了原始字节，覆盖空数据、中文、NUL 字节和 1472 字节上限。 |
| 工作台 | Edge 以真实引擎验证 Ping、UDP、双向帧字节、清空与导出、网线断开与重接、目标超时、V1 隐藏和 390 像素布局。截图和收发证据在 artifacts/v0100-ethernet-source-mobile.png 及 artifacts/v0100-ethernet-source.json。 |

V2 的原板固定网络保持在原理图定义的引脚。仿真为功能级模型，虚拟链路只在本机内存中处理。真实网络桥接、DHCP、PTP、增强 DMA 描述符、周期和电气时序超出本次验收范围。

在线版本和 SHA-256 清单见 [0.10.0 发行页](https://github.com/Epiphany-Lucky/cimc-simulator/releases/tag/v0.10.0)。

## 安装与发行

标签 v0.10.0 指向 ddb411cd43fb56ab8d1236241a2ccd99e100d3a0。Windows 安装版、便携版、HTML 本地包、Ubuntu/Debian 安装版和 Linux 便携版均来自同一轮 CI。发行草稿及公开版的五份安装分发与 SHA-256 清单逐项核对通过。[所选 CI](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/46589116981)

所选 Windows 包通过原生 WebView2 安装、真实固件 Ping 和 UDP、重装及卸载。便携版及 HTML 本地包在 Edge 核对双向帧字节。所选 Linux 便携包在 WSL 验证原生引擎、网口最大 UDP 长度、空 UDP、复位、链路恢复和启动器生命周期。证据见 artifacts/v0100-ci-wpf-ethernet.json、artifacts/v0100-ethernet-ci-win-x64.json、artifacts/v0100-ethernet-ci-html-local.json、artifacts/v0100-frozen-ethernet-linux.json 和 artifacts/v0100-same-linux-wsl.json。

本机已安装的 0.9.0 经应用内接口发现和下载 0.10.0，验证安装器 SHA-256 为 e3b0b6d89eab501607ec312dd1329563c9512cbbfff5a14942d7e8b5ede9f1f0。为保留当时正在运行的三个旧引擎，将该安装器安装到 D:\CIMC Studio 0.10.0，核对注册版本和安装文件，并更新原快捷方式。同一正式安装版的工作台通过 Ping、UDP 和链路复测。证据见 artifacts/v0100-production-upgrade.json 和 artifacts/v0100-ethernet-installed-win-x64.json。

Windows、Linux GHCR Packages 发布后重新拉取并校验。清理了 0.9.0 的 6 个旧发行附件、2 个旧 Packages 版本、本地 19 个旧分发目标及 2 个空目录。源码、公告和安装验收证据继续保留。[Packages 验收](https://github.com/Epiphany-Lucky/cimc-simulator/actions/runs/46592509609) · [远端清理记录](releases/cleanup-v0.10.0.json)
