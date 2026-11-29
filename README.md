# Garmin Personal connector for ChatGPT

A read-only MCP server for Garmin's official Personal API. It uses Node.js 22 or
later and has no third-party runtime dependencies.

| Tool | Data |
| --- | --- |
| `garmin_activities` | Recent activity summaries with distance, duration, elevation, speed and heart rate when available. Supports pagination and optional dates. |
| `garmin_activity_details` | Activity metrics, available power, cadence and heart rate, plus recorded lap splits. |
| `garmin_activity_history` | Up to 366 dates with automatic batching and pagination, totals, monthly and sport breakdowns, and standout activities. |
| `garmin_sleep` | Daily sleep summaries for the requested dates. |
| `garmin_hrv` | Daily heart rate variability summaries for the requested dates. |
| `garmin_body_battery` | Daily Body Battery reports for the requested dates. |

The remaining tools cover Garmin’s documented Personal API operations:

| Area | Tools |
| --- | --- |
| Activities | `garmin_activity_types`, `garmin_activity_workouts`, `garmin_download_activity` |
| Wellness | `garmin_steps`, `garmin_stress`, `garmin_hydration`, `garmin_daily_summaries`, `garmin_wellness_activities` |
| Detailed readings | `garmin_sleep_detail`, `garmin_hrv_detail`, `garmin_heart_rate`, `garmin_heart_rate_zones`, `garmin_spo2` |
| Fitness and weight | `garmin_fitness_age`, `garmin_vo2_max`, `garmin_weight`, `garmin_weight_measurements`, `garmin_weight_goals` |
| Nutrition and profile | `garmin_nutrition`, `garmin_profile` |
| Cycle data | `garmin_menstrual_cycle`, `garmin_menstrual_day` |

Activity search and history accept Garmin’s activity type and subtype keys.
The download tool provides a direct link. For a local installation, open the
link on the machine running the server. The hosted edition requires an
authenticated browser session. Original ZIPs and FIT parsing are limited to
16 MiB. The connector does not automatically request any health records.

The sleep, HRV and Body Battery summary calls use an inclusive date range of up to 14 days. Activity calls
return 10 records by default and omit route coordinates. History defaults to a compact summary and can include individual activities. Detail lookup reads the original FIT archive in memory when the detail payload omits recorded laps. Data availability
depends on the device and what has synced to Garmin Connect.

## Run locally

1. Extract this archive onto a computer you control that can reach
   `personal.connectapi.garmin.com`. Open a terminal in the extracted
   `garmin-connector` folder and run `node --test server.test.mjs tools.test.mjs` to check the build.
2. Create a Personal API key in [Garmin Connect](https://connect.garmin.com/).
   Follow [Garmin's key creation instructions](https://developer.garmin.com/gc-developer-program/personal/personal-faq/).
3. Use a local secret manager to inject `GARMIN_PERSONAL_API_KEY` into the
   connector process, or enter it at a masked prompt.

   PowerShell 7.2 or later:

   ```powershell
   $env:GARMIN_PERSONAL_API_KEY = Read-Host "Garmin Personal API key" -MaskInput
   try { node server.mjs } finally { Remove-Item Env:GARMIN_PERSONAL_API_KEY }
   ```

   Bash:

   ```bash
   read -rsp 'Garmin Personal API key: ' garmin_key && printf '\n' &&
     GARMIN_PERSONAL_API_KEY="$garmin_key" node server.mjs
   unset garmin_key
   ```

The server listens at `http://127.0.0.1:8787/mcp`. Set `GARMIN_MCP_PORT` if
you need a different port. The key stays in the connector process and its
short-lived access token is cached in memory. Keep credentials out of the
archive, chat and version control. Restart the connector when rotating the key.

## Connect ChatGPT privately

1. In OpenAI Platform, create or select a [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels)
   associated with the ChatGPT workspace you intend to use. This requires
   tunnel permissions and workspace permission to add custom MCP servers.
2. On the same trusted host, configure the official `tunnel-client` using its
   HTTP profile. In the setup, use your tunnel ID and specify
   `--mcp-server-url http://127.0.0.1:8787/mcp`. Provide the tunnel runtime key
   separately as `CONTROL_PLANE_API_KEY`. Run the client's `doctor` check and
   then start its profile. Keep both processes running.
3. On ChatGPT web, open **Plugins → + → Add custom MCP server**. Name the
   plugin **Garmin Personal**, choose **Tunnel**, select your tunnel and choose
   **No authentication** for this private, single-user server. Review the 28
   discovered tools. Keep the plugin accessible only to yourself. The tunnel
   controls access and the server has no separate user login. Do not publish
   the plugin to other workspace members or forward the loopback port publicly.
4. Enable **Garmin Personal** in a new chat and ask, “Use Garmin Personal to
   show my latest activity.” Compare the activity date and title with Garmin
   Connect to verify the live connection.

The tests make local MCP requests against synthetic Garmin responses. The first
request using your key is the live verification. Garmin can return no data for
a date or metric your device did not record or sync.
