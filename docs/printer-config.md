# Printer configuration

The admin UI reads printer defaults from the **main app's** environment and can store an override per branch.

## Environment defaults

Add these variables to the main app `.env`:

| Variable          | Default                | Notes                                                    |
| ----------------- | ---------------------- | -------------------------------------------------------- |
| `PRINTER_ADDRESS` | `tcp://127.0.0.1:9100` | Accepts `host`, `host:port`, `tcp://host:port` or `usb`. |
| `PRINTER_PORT`    | `9100`                 | Integer between 1 and 65535. Ignored for `usb`.          |

The API exposes the non-secret effective defaults at `GET /admin/printer-defaults`.

## Branch override

In the admin, open **Configuración técnica → Configuración de impresión**. Each branch shows:

- the effective target;
- its source: `.env` or `Base de datos`;
- editable `Dirección` and `Puerto` fields.

Saving sends both values to `PUT /admin/branches/:id`. The API stores one canonical value in `branch.printer_address`: `tcp://host:port` or `usb`. **Limpiar override** sends `printerAddress: null` and restores the `.env` default.

Precedence: `branch.printer_address` → main app `.env` → built-in defaults.

This ABM is local to the API/admin configuration. It does not modify `apps/print-agent/config.json` or push changes to a remote print agent.
