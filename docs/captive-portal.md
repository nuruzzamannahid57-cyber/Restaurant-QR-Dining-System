# Venue Wi-Fi, captive portal and guest isolation

Two networks, one rule: **guests never reach the staff consoles, the POS or the
management interface.** The app is designed for open, untrusted guest Wi-Fi — but the
isolation is what stops a guest on the same network from reaching anything else.

## 1. What each zone is for

| VLAN          | Who                                               | Can reach                                                                             |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------- |
| 10 Guest      | guest phones/tablets                              | internet + the QR URL; **no** other guest device (client isolation), no VLAN 20/30/40 |
| 20 Staff      | kitchen display, waiter tablets, cashier terminal | internet (HTTPS to the app), printers; no inbound from VLAN 10                        |
| 30 POS        | card terminal, drawer, receipt printer            | vendor-supported segmentation; never in VLAN 10                                       |
| 40 Management | router, APs, NAS, cameras                         | wired management port or VPN only                                                     |

## 2. MikroTik (RouterOS 7)

```
/interface bridge port add bridge=bridge-guest interface=ether3 pvid=10
/interface vlan add name=vlan10-guest vlan-id=10 interface=bridge

/ip pool add name=pool-guest ranges=10.10.0.10-10.10.0.250
/ip dhcp-server add name=dhcp-guest interface=vlan10-guest address-pool=pool-guest lease-time=1h
/ip dhcp-server network add address=10.10.0.0/24 gateway=10.10.0.1 dns-server=10.10.0.1

# guest isolation + captive portal redirect
/interface bridge set bridge-guest  # use horizon below for client isolation
/interface bridge port set [find bridge=bridge-guest] horizon=1
/ip hotspot profile add name=hs-guest hotspot-address=10.10.0.1 \
  dns-name=wifi.example.com login-by=cookie,http-chap
/ip hotspot add name=hotspot-guest interface=vlan10-guest address-pool=pool-guest \
  profile=hs-guest disabled=no
# walled garden: only the app and the payment gateway are reachable before login
/ip hotspot walled-garden add dst-host=*.example.com
/ip hotspot walled-garden add dst-host=*.sslcommerz.com

# VLAN 10 cannot reach VLAN 20/30/40
/ip firewall filter add chain=forward src-address=10.10.0.0/24 \
  dst-address-list=management action=drop
/ip firewall filter add chain=forward src-address=10.10.0.0/24 \
  dst-address=10.20.0.0/16 action=drop
```

`horizon=1` on every guest bridge port is what provides client isolation (each port
becomes its own horizon).

## 3. UniFi (controller 8.x)

1. **Settings → Networks** → _Guest_ network, VLAN 10, DHCP on.
2. Enable **Client Device Isolation** on the guest network, and **Guest Policy** so
   VLAN 10 cannot route to corporate networks.
3. **Wi-Fi → Guest SSID** → attach the guest network; enable the **Hotspot Portal**
   with a click-through or voucher method, and add the app domain + gateway domains as
   **Walled Garden** entries.
4. **Firewall rules**: drop VLAN10 → VLAN20/30/40 (both directions), allow
   VLAN10 → WAN.
5. Enable **Rate limiting** per client (e.g. 10/10 Mbps) so one phone cannot starve
   the room.

## 4. OpenWrt (22.03+)

```bash
# guest interface
uci set network.guest=interface
uci set network.guest.proto='static'
uci set network.guest.ipaddr='10.10.0.1'
uci set network.guest.netmask='255.255.255.0'
uci set dhcp.guest=dhcp
uci set dhcp.guest.interface='guest'
uci set dhcp.guest.start='10'
uci set dhcp.guest.limit='240'
uci set dhcp.guest.leasetime='1h'
uci commit

# isolation: guest zone forwards only to WAN
uci set firewall.guest=zone
uci set firewall.guest.name='guest'
uci set firewall.guest.network='guest'
uci set firewall.guest.input='REJECT'
uci set firewall.guest.output='ACCEPT'
uci set firewall.guest.forward='REJECT'
uci add_list firewall.guest.network='guest'

uci add firewall forwarding
uci set firewall.@forwarding[-1].src='guest'
uci set firewall.@forwarding[-1].dest='wan'

# block guest → LAN explicitly
uci add firewall rule
uci set firewall.@rule[-1].name='guest-to-lan'
uci set firewall.@rule[-1].src='guest'
uci set firewall.@rule[-1].dest='lan'
uci set firewall.@rule[-1].target='REJECT'

# client isolation on the guest SSID
uci set wireless.default_radio0.isolate='1'
uci commit
/etc/init.d/network restart && /etc/init.d/firewall restart && wifi reload
```

Captive portal: `opkg install nodogsplash` (or `opennds`), then point its _failsafe_
walled garden at the app domain and the gateway domain.

## 5. When there is no captive portal

Not every venue has a controller, and a portal is a convenience, not a requirement.

- **Fallback A — open SSID, isolation via the AP.** Most consumer APs have a "guest
  network" switch; turn it on. Verify from two phones: they must not see each other
  and must not reach `192.168.x.1` of the staff network.
- **Fallback B — QR-only.** Guests use their own mobile data. The product works fully
  over the internet; the venue network is an optimisation. Print the short domain
  under the QR so nobody has to type a long URL.
- **Fallback C — one staff hotspot.** If the venue has no guest Wi-Fi at all, a
  dedicated phone hotspot with the same SSID at every table works; isolate it by
  turning on "client isolation" in the hotspot settings (Android) or using a cheap
  travel router with a guest network.

## 6. Verification after any network change

Run these from **three** devices (two guests, one staff):

1. Guest A can load the QR URL and order.
2. Guest A **cannot** reach Guest B (`ping` the other phone's IP fails).
3. Guest A **cannot** reach the staff console address, the NAS, or the router UI.
4. Staff tablet reaches the console and the printer.
5. The management interface is unreachable from VLAN 10.
6. Rate limit: a speed test from a guest phone shows the configured cap.

Record the result in the UAT sheet (`docs/uat-checklist.md`); a network change without
this check is how the guest and staff networks quietly become one.
