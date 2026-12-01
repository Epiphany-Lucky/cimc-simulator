/* CIMC V2 GD32F470 / LAN8720A RMII Ethernet probe. */
#include <stdint.h>

#define BIT(n) (1u << (n))
#define REG(address) (*(volatile uint32_t *)(address))
#define GPIOA 0x40020000u
#define GPIOB 0x40020400u
#define GPIOC 0x40020800u
#define GPIOD 0x40020C00u
#define RCU_CTL REG(0x40023800u)
#define RCU_CFG0 REG(0x40023808u)
#define RCU_AHB1RST REG(0x40023810u)
#define RCU_AHB1EN REG(0x40023830u)
#define RCU_APB2EN REG(0x40023844u)
#define SYSCFG_CFG1 REG(0x40013804u)
#define SYSTICK_CTL REG(0xE000E010u)
#define SYSTICK_LOAD REG(0xE000E014u)
#define SYSTICK_VAL REG(0xE000E018u)
#define NVIC_ISER1 REG(0xE000E104u)
#define ENET(offset) REG(0x40028000u + (offset))
#define MAC_CFG ENET(0x0000u)
#define MAC_PHY_CTL ENET(0x0010u)
#define MAC_PHY_DATA ENET(0x0014u)
#define MAC_ADDR0H ENET(0x0040u)
#define MAC_ADDR0L ENET(0x0044u)
#define DMA_BCTL ENET(0x1000u)
#define DMA_TPEN ENET(0x1004u)
#define DMA_RPEN ENET(0x1008u)
#define DMA_RDTADDR ENET(0x100Cu)
#define DMA_TDTADDR ENET(0x1010u)
#define DMA_STAT ENET(0x1014u)
#define DMA_CTL ENET(0x1018u)
#define DMA_INTEN ENET(0x101Cu)

#define DMA_TS BIT(0)
#define DMA_TBU BIT(2)
#define DMA_RS BIT(6)
#define DMA_RBU BIT(7)
#define DMA_NI BIT(16)
#define DESC_DMA_OWN BIT(31)
#define TX_CHAIN BIT(20)
#define TX_FIRST BIT(28)
#define TX_LAST BIT(29)
#define TX_IRQ BIT(30)
#define RX_LAST BIT(8)
#define RX_FIRST BIT(9)
#define RX_ERROR BIT(15)
#define RX_CHAIN BIT(14)
#define DESCRIPTOR_COUNT 2u
#define BUFFER_SIZE 1536u

#define ETH_HEADER 14u
#define ETH_FRAME_MIN 60u
#define ETH_FRAME_MAX 1514u
#define TYPE_IPV4 0x0800u
#define TYPE_ARP 0x0806u
#define ARP_LENGTH 28u
#define IPV4_HEADER 20u
#define ICMP_ECHO 8u
#define UDP_HEADER 8u
#define UDP_ECHO_PORT 5000u
#define PHY_CLOCK_RANGE (2u << 2) /* 25 MHz HCLK / 16 */
#define PHY_BUSY BIT(0)
#define PHY_WRITE BIT(1)
#define PHY_BMCR 0u
#define PHY_BMSR 1u
#define PHY_ID1 2u
#define PHY_ID2 3u
#define PHY_SCSR 31u
#define PHY_LINK BIT(2)

typedef struct {
    volatile uint32_t status;
    volatile uint32_t control;
    volatile uint32_t buffer;
    volatile uint32_t next;
} descriptor_t;

typedef struct {
    uint32_t magic;
    uint32_t phy_id;
    uint32_t phy_address;
    uint32_t link_up;
    uint32_t rx_irqs;
    uint32_t tx_irqs;
    uint32_t arp_replies;
    uint32_t ping_replies;
    uint32_t udp_replies;
} mailbox_t;

#define MAILBOX (*(volatile mailbox_t *)0x2001F000u)

static const uint8_t board_mac[6] = {2, 0, 0, 0, 0, 2};
static const uint8_t broadcast[6] = {255, 255, 255, 255, 255, 255};
static const uint8_t board_ip[4] = {192, 168, 10, 2};
static descriptor_t rx_descriptors[DESCRIPTOR_COUNT];
static descriptor_t tx_descriptors[DESCRIPTOR_COUNT];
static uint32_t rx_buffers[DESCRIPTOR_COUNT][BUFFER_SIZE / 4u];
static uint32_t tx_buffers[DESCRIPTOR_COUNT][BUFFER_SIZE / 4u];

static void copy_bytes(uint8_t *to, const uint8_t *from, uint32_t length)
{
    while (length-- != 0u) {
        *to++ = *from++;
    }
}

static uint32_t equal_bytes(const uint8_t *left, const uint8_t *right, uint32_t length)
{
    while (length-- != 0u) {
        if (*left++ != *right++) {
            return 0u;
        }
    }
    return 1u;
}

static uint16_t get_be16(const uint8_t *bytes)
{
    return (uint16_t)(((uint16_t)bytes[0] << 8) | bytes[1]);
}

static void put_be16(uint8_t *bytes, uint16_t value)
{
    bytes[0] = (uint8_t)(value >> 8);
    bytes[1] = (uint8_t)value;
}

static uint16_t checksum(const uint8_t *bytes, uint32_t length, uint32_t sum)
{
    while (length >= 2u) {
        sum += get_be16(bytes);
        bytes += 2;
        length -= 2u;
    }
    if (length != 0u) {
        sum += (uint32_t)bytes[0] << 8;
    }
    while ((sum >> 16) != 0u) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return (uint16_t)~sum;
}

static uint32_t udp_seed(const uint8_t *ip, uint16_t length)
{
    return get_be16(ip + 12) + get_be16(ip + 14) +
           get_be16(ip + 16) + get_be16(ip + 18) + length + 17u;
}

static uint32_t arp_reply(uint8_t *reply, const uint8_t *frame, uint32_t length)
{
    const uint8_t *arp = frame + ETH_HEADER;
    uint8_t *out = reply + ETH_HEADER;
    if (length < ETH_HEADER + ARP_LENGTH ||
        get_be16(arp) != 1u || get_be16(arp + 2) != TYPE_IPV4 ||
        arp[4] != 6u || arp[5] != 4u || get_be16(arp + 6) != 1u ||
        !equal_bytes(arp + 8, frame + 6, 6u) ||
        !equal_bytes(arp + 24, board_ip, 4u)) {
        return 0u;
    }
    copy_bytes(out, arp, 8u);
    put_be16(out + 6, 2u);
    copy_bytes(out + 8, board_mac, 6u);
    copy_bytes(out + 14, board_ip, 4u);
    copy_bytes(out + 18, arp + 8, 10u);
    MAILBOX.arp_replies++;
    return ETH_HEADER + ARP_LENGTH;
}

static uint32_t ipv4_reply(uint8_t *reply, const uint8_t *frame, uint32_t length)
{
    const uint8_t *ip = frame + ETH_HEADER;
    uint8_t *out = reply + ETH_HEADER;
    const uint8_t *packet = ip + IPV4_HEADER;
    uint8_t *response = out + IPV4_HEADER;
    uint16_t ip_length;
    uint16_t packet_length;
    uint16_t udp_sum;

    if (length < ETH_HEADER + IPV4_HEADER || ip[0] != 0x45u ||
        (get_be16(ip + 6) & 0xBFFFu) != 0u ||
        checksum(ip, IPV4_HEADER, 0u) != 0u ||
        !equal_bytes(ip + 16, board_ip, 4u) ||
        ip[12] == 0u || ip[12] >= 224u) {
        return 0u;
    }
    ip_length = get_be16(ip + 2);
    if (ip_length > length - ETH_HEADER || ip_length < IPV4_HEADER + 8u) {
        return 0u;
    }
    packet_length = (uint16_t)(ip_length - IPV4_HEADER);
    if (ip[9] == 1u && packet[0] == ICMP_ECHO && packet[1] == 0u &&
        checksum(packet, packet_length, 0u) == 0u) {
        copy_bytes(response, packet, packet_length);
        response[0] = 0u;
        put_be16(response + 2, 0u);
        put_be16(response + 2, checksum(response, packet_length, 0u));
        MAILBOX.ping_replies++;
    } else if (ip[9] == 17u && get_be16(packet) != 0u &&
               get_be16(packet + 2) == UDP_ECHO_PORT &&
               get_be16(packet + 4) == packet_length &&
               (get_be16(packet + 6) == 0u ||
                checksum(packet, packet_length, udp_seed(ip, packet_length)) == 0u)) {
        copy_bytes(response, packet, packet_length);
        put_be16(response, UDP_ECHO_PORT);
        put_be16(response + 2, get_be16(packet));
        put_be16(response + 6, 0u);
        udp_sum = checksum(response, packet_length, udp_seed(ip, packet_length));
        put_be16(response + 6, udp_sum == 0u ? 0xFFFFu : udp_sum);
        MAILBOX.udp_replies++;
    } else {
        return 0u;
    }
    copy_bytes(out, ip, IPV4_HEADER);
    out[8] = 64u;
    copy_bytes(out + 12, board_ip, 4u);
    copy_bytes(out + 16, ip + 12, 4u);
    put_be16(out + 10, 0u);
    put_be16(out + 10, checksum(out, IPV4_HEADER, 0u));
    return ETH_HEADER + ip_length;
}

static uint32_t make_reply(uint8_t *reply, const uint8_t *frame, uint32_t length)
{
    uint32_t size = 0u;
    uint16_t type;
    if (length < ETH_HEADER || (frame[6] & 1u) != 0u) {
        return 0u;
    }
    type = get_be16(frame + 12);
    if (type == TYPE_ARP &&
        (equal_bytes(frame, broadcast, 6u) || equal_bytes(frame, board_mac, 6u))) {
        size = arp_reply(reply, frame, length);
    } else if (type == TYPE_IPV4 && equal_bytes(frame, board_mac, 6u)) {
        size = ipv4_reply(reply, frame, length);
    }
    if (size == 0u) {
        return 0u;
    }
    copy_bytes(reply, frame + 6, 6u);
    copy_bytes(reply + 6, board_mac, 6u);
    put_be16(reply + 12, type);
    while (size < ETH_FRAME_MIN) {
        reply[size++] = 0u;
    }
    return size;
}

static void rmii_pin(uint32_t gpio, uint32_t pin)
{
    uint32_t shift = pin * 2u;
    uint32_t af_reg = gpio + 0x20u + (pin / 8u) * 4u;
    uint32_t af_shift = (pin % 8u) * 4u;
    REG(af_reg) = (REG(af_reg) & ~(15u << af_shift)) | (11u << af_shift);
    REG(gpio + 0x08u) |= 3u << shift;
    REG(gpio) = (REG(gpio) & ~(3u << shift)) | (2u << shift);
}

static void delay_ms(uint32_t milliseconds)
{
    SYSTICK_LOAD = milliseconds * 25000u - 1u;
    SYSTICK_VAL = 0u;
    SYSTICK_CTL = BIT(2) | BIT(0);
    while ((SYSTICK_CTL & BIT(16)) == 0u) {}
    SYSTICK_CTL = 0u;
}

static void configure_board(void)
{
    RCU_CTL |= BIT(16); /* V2 25 MHz HXTAL */
    while ((RCU_CTL & BIT(17)) == 0u) {}
    RCU_CFG0 = (RCU_CFG0 & ~3u) | 1u;
    while ((RCU_CFG0 & (3u << 2)) != BIT(2)) {}

    RCU_AHB1EN |= 15u;
    RCU_APB2EN |= BIT(14);
    RCU_AHB1RST |= BIT(25);
    SYSCFG_CFG1 |= BIT(23);
    REG(GPIOD + 0x18u) = BIT(19);
    REG(GPIOD) = (REG(GPIOD) & ~(3u << 6)) | BIT(6);
    delay_ms(30u); /* Allow the LAN8720A power-up reset interval. */
    REG(GPIOD + 0x18u) = BIT(3);
    delay_ms(1u);

    rmii_pin(GPIOA, 1u);  /* REF_CLK */
    rmii_pin(GPIOA, 2u);  /* MDIO */
    rmii_pin(GPIOA, 7u);  /* CRS_DV */
    rmii_pin(GPIOB, 11u); /* TX_EN */
    rmii_pin(GPIOB, 12u); /* TXD0 */
    rmii_pin(GPIOB, 13u); /* TXD1 */
    rmii_pin(GPIOC, 1u);  /* MDC */
    rmii_pin(GPIOC, 4u);  /* RXD0 */
    rmii_pin(GPIOC, 5u);  /* RXD1 */
    RCU_AHB1RST &= ~BIT(25);
    RCU_AHB1EN |= BIT(25) | BIT(26) | BIT(27);
    DMA_BCTL = BIT(0);
    while ((DMA_BCTL & BIT(0)) != 0u) {}
}

static void phy_request(uint32_t phy, uint32_t reg, uint32_t flags)
{
    MAC_PHY_CTL = PHY_CLOCK_RANGE | (phy << 11) | (reg << 6) | flags | PHY_BUSY;
    while ((MAC_PHY_CTL & PHY_BUSY) != 0u) {}
}

static uint16_t phy_read(uint32_t phy, uint32_t reg)
{
    phy_request(phy, reg, 0u);
    return (uint16_t)MAC_PHY_DATA;
}

static uint32_t find_phy(void)
{
    for (;;) {
        for (uint32_t address = 0u; address < 2u; address++) {
            uint16_t id1 = phy_read(address, PHY_ID1);
            uint16_t id2 = phy_read(address, PHY_ID2);
            if (id1 == 0x0007u && (id2 & 0xFFF0u) == 0xC0F0u) {
                MAILBOX.phy_id = ((uint32_t)id1 << 16) | id2;
                MAILBOX.phy_address = address;
                return address;
            }
        }
        delay_ms(1u);
    }
}

static void update_link(uint32_t phy)
{
    uint32_t up;
    (void)phy_read(phy, PHY_BMSR); /* Clear the latch-low link indication. */
    up = (phy_read(phy, PHY_BMSR) & PHY_LINK) != 0u;
    if (up && !MAILBOX.link_up) {
        uint32_t mode = (phy_read(phy, PHY_SCSR) >> 2) & 7u;
        uint32_t config = MAC_CFG & ~(BIT(14) | BIT(11));
        if (mode == 6u || mode == 2u) {
            config |= BIT(14);
        }
        if (mode == 6u || mode == 5u) {
            config |= BIT(11);
        }
        MAC_CFG = config;
    }
    MAILBOX.link_up = up;
}

static void start_dma(void)
{
    for (uint32_t index = 0u; index < DESCRIPTOR_COUNT; index++) {
        uint32_t next = (index + 1u) % DESCRIPTOR_COUNT;
        rx_descriptors[index].control = RX_CHAIN | BUFFER_SIZE;
        rx_descriptors[index].buffer = (uint32_t)rx_buffers[index];
        rx_descriptors[index].next = (uint32_t)&rx_descriptors[next];
        rx_descriptors[index].status = DESC_DMA_OWN;
        tx_descriptors[index].control = 0u;
        tx_descriptors[index].buffer = (uint32_t)tx_buffers[index];
        tx_descriptors[index].next = (uint32_t)&tx_descriptors[next];
        tx_descriptors[index].status = TX_CHAIN;
    }
    __dmb(0xFu);
    MAC_ADDR0H = BIT(31) | (2u << 8);
    MAC_ADDR0L = 2u;
    DMA_BCTL = 1u << 8; /* Normal 4-word descriptors, single-beat DMA bursts. */
    DMA_RDTADDR = (uint32_t)rx_descriptors;
    DMA_TDTADDR = (uint32_t)tx_descriptors;
    DMA_STAT = DMA_NI | DMA_RS | DMA_TS | DMA_RBU | DMA_TBU;
    DMA_INTEN = DMA_NI | DMA_RS | DMA_TS;
    NVIC_ISER1 = BIT(61u - 32u);
    MAC_CFG = BIT(14) | BIT(11) | BIT(3) | BIT(2);
    DMA_CTL = BIT(25) | BIT(21) | BIT(13) | BIT(1);
}

void ENET_IRQHandler(void)
{
    uint32_t status = DMA_STAT & (DMA_NI | DMA_RS | DMA_TS);
    DMA_STAT = status;
    if ((status & DMA_RS) != 0u) {
        MAILBOX.rx_irqs++;
    }
    if ((status & DMA_TS) != 0u) {
        MAILBOX.tx_irqs++;
    }
}

void Reset_Handler(void)
{
    uint32_t phy;
    uint32_t rx = 0u;
    uint32_t tx = 0u;
    uint32_t iterations = 0u;
    MAILBOX.magic = 0u;
    MAILBOX.phy_id = 0u;
    MAILBOX.phy_address = 0u;
    MAILBOX.link_up = 0u;
    MAILBOX.rx_irqs = 0u;
    MAILBOX.tx_irqs = 0u;
    MAILBOX.arp_replies = 0u;
    MAILBOX.ping_replies = 0u;
    MAILBOX.udp_replies = 0u;

    configure_board();
    phy = find_phy();
    MAC_PHY_DATA = BIT(12) | BIT(9); /* Enable and restart autonegotiation. */
    phy_request(phy, PHY_BMCR, PHY_WRITE);
    start_dma();
    update_link(phy);
    MAILBOX.magic = 0x454E4554u; /* ENET */

    for (;;) {
        uint32_t status = rx_descriptors[rx].status;
        uint32_t length = (status >> 16) & 0x3FFFu;
        uint32_t reply_size = 0u;
        if ((iterations++ & 0xFFu) == 0u) {
            update_link(phy);
        }
        if ((status & DESC_DMA_OWN) != 0u ||
            (tx_descriptors[tx].status & DESC_DMA_OWN) != 0u) {
            continue;
        }
        __dmb(0xFu);
        if ((status & (RX_ERROR | RX_FIRST | RX_LAST)) == (RX_FIRST | RX_LAST) &&
            length >= ETH_HEADER + 4u && length <= ETH_FRAME_MAX + 4u) {
            reply_size = make_reply((uint8_t *)tx_buffers[tx],
                                    (const uint8_t *)rx_buffers[rx], length - 4u);
        }
        __dmb(0xFu);
        rx_descriptors[rx].status = DESC_DMA_OWN;
        rx = (rx + 1u) % DESCRIPTOR_COUNT;
        if ((DMA_STAT & DMA_RBU) != 0u) {
            DMA_STAT = DMA_RBU;
            DMA_RPEN = 0u;
        }
        if (reply_size != 0u) {
            tx_descriptors[tx].control = reply_size;
            __dmb(0xFu);
            tx_descriptors[tx].status = DESC_DMA_OWN | TX_IRQ | TX_LAST | TX_FIRST | TX_CHAIN;
            DMA_STAT = DMA_TBU;
            DMA_TPEN = 0u;
            tx = (tx + 1u) % DESCRIPTOR_COUNT;
        }
    }
}

__attribute__((section(".isr_vector"), used))
const void *const vectors[16u + 62u] = {
    [0] = (void *)0x20010000u,
    [1] = (void *)Reset_Handler,
    [16u + 61u] = (void *)ENET_IRQHandler,
};
