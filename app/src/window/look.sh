# Sent to a server to learn how it is doing. It only reads.
. /etc/os-release 2>/dev/null
echo "os=${PRETTY_NAME:-$(uname -sr)}"
cut -d. -f1 /proc/uptime 2>/dev/null | sed 's/^/up=/'
awk '/^MemTotal/{t=$2} /^MemAvailable/{a=$2} END{if(t&&a)print "memory=" (t-a)*1024 " " t*1024}' /proc/meminfo 2>/dev/null
df -Pk / 2>/dev/null | awk 'NR==2{print "disk=" $3*1024 " " ($3+$4)*1024}'
[ -r /sys/class/thermal/thermal_zone0/temp ] && echo "heat=$(cat /sys/class/thermal/thermal_zone0/temp)"
[ -e /var/run/reboot-required ] && echo "restart=1"
if [ -r /proc/stat ]; then a=$(head -1 /proc/stat); sleep 1; b=$(head -1 /proc/stat)
echo "$a $b" | awk '{n=NF/2; for(i=2;i<=n&&i<=9;i++){x=$(i+n)-$i; t+=x; if(i==5||i==6)d+=x} if(t>0)printf "cpu=%d\n",100*(t-d)/t}'; fi
