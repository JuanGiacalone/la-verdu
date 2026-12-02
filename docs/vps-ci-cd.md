1. VPS-side polling (simplest, zero inbound ports). Put a cron job on the VPS that runs git fetch in the repo and, when new commits exist, pulls and restarts the app:

# /etc/cron.d/deploy — runs every 5 min

*/5 * * * * deploy sh -c 'cd /opt/app &amp;&amp; git fetch --quiet &amp;&amp; git diff --quiet HEAD origin/main || git pull --ff-only &amp;&amp; sudo systemctl restart myapp'

This is plain automation, not real CI — it deploys when the VPS notices, not when you push.
