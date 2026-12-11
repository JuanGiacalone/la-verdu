import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  getBusiness,
  getPrinterDefaults,
  listBranches,
  listOpsStatus,
  updateBranch,
  updateBusiness,
} from "../api/endpoints.js";
import type { Branch, Business, OpsStatus, PrinterDefaults } from "../api/types.js";
import { BranchesPage } from "./BranchesPage.js";
import { CatalogPage } from "./CatalogPage.js";
import { type ConfigTab, parseConfigTab } from "./configTabs.js";
import { deriveEffectivePrinterTarget } from "./printerConfig.js";
import { StaffPage } from "./StaffPage.js";

interface PrinterFormState {
  address: string;
  port: string;
}

function printerFormForBranch(branch: Branch, defaults: PrinterDefaults): PrinterFormState {
  const effective = deriveEffectivePrinterTarget(branch.printerAddress, defaults);
  return { address: effective.address, port: effective.port?.toString() ?? "" };
}

function GeneralConfigPanel() {
  const [ops, setOps] = useState<OpsStatus | null>(null);
  const [business, setBusiness] = useState<Business | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [printerDefaults, setPrinterDefaults] = useState<PrinterDefaults | null>(null);
  const [branches, setBranches] = useState<Branch[]>([]);
  const [printerForms, setPrinterForms] = useState<Record<string, PrinterFormState>>({});
  const [printerError, setPrinterError] = useState<string | null>(null);
  const [savingPrinter, setSavingPrinter] = useState<string | null>(null);
  const [savedPrinter, setSavedPrinter] = useState<string | null>(null);

  // Form state
  const [name, setName] = useState("");
  const [ownerName, setOwnerName] = useState("");
  const [phoneE164, setPhoneE164] = useState("");
  const [addressText, setAddressText] = useState("");
  const [agentNotes, setAgentNotes] = useState("");

  useEffect(() => {
    listOpsStatus()
      .then(setOps)
      .catch((e) => setError(e instanceof Error ? e.message : "Error"));
    getBusiness()
      .then((b) => {
        setBusiness(b);
        setName(b.name);
        setOwnerName(b.ownerName ?? "");
        setPhoneE164(b.phoneE164 ?? "");
        setAddressText(b.addressText ?? "");
        setAgentNotes(b.agentNotes ?? "");
      })
      .catch(() => {
        // No business configured yet; leave form empty
      });
    Promise.all([getPrinterDefaults(), listBranches()])
      .then(([defaults, branchList]) => {
        setPrinterDefaults(defaults);
        setBranches(branchList);
        setPrinterForms(
          Object.fromEntries(
            branchList.map(
              (branch) => [branch.id, printerFormForBranch(branch, defaults)] as const,
            ),
          ),
        );
      })
      .catch((e) => setPrinterError(e instanceof Error ? e.message : "Error"));
  }, []);

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      const updated = await updateBusiness({
        name,
        ownerName: ownerName || null,
        phoneE164: phoneE164 || null,
        addressText: addressText || null,
        agentNotes: agentNotes || null,
      });
      setBusiness(updated);
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Error al guardar");
    } finally {
      setSaving(false);
    }
  };

  function applyUpdatedPrinterBranch(updated: Branch) {
    if (!printerDefaults) return;
    setBranches((current) =>
      current.map((branch) => (branch.id === updated.id ? updated : branch)),
    );
    setPrinterForms((current) => ({
      ...current,
      [updated.id]: printerFormForBranch(updated, printerDefaults),
    }));
  }

  async function handleSavePrinter(e: React.FormEvent, branch: Branch) {
    e.preventDefault();
    const form = printerForms[branch.id];
    if (!form || !printerDefaults) return;
    setSavingPrinter(branch.id);
    setSavedPrinter(null);
    setPrinterError(null);
    try {
      const address = form.address.trim();
      const isUsb = address.toLowerCase() === "usb";
      const updated = await updateBranch(branch.id, {
        printerAddress: address,
        ...(isUsb ? {} : { printerPort: Number(form.port) }),
      });
      applyUpdatedPrinterBranch(updated);
      setSavedPrinter(branch.id);
    } catch (err) {
      setPrinterError(err instanceof Error ? err.message : "Error al guardar la impresora");
    } finally {
      setSavingPrinter(null);
    }
  }

  async function handleClearPrinter(branch: Branch) {
    if (!printerDefaults) return;
    setSavingPrinter(branch.id);
    setSavedPrinter(null);
    setPrinterError(null);
    try {
      const updated = await updateBranch(branch.id, { printerAddress: null });
      applyUpdatedPrinterBranch(updated);
      setSavedPrinter(branch.id);
    } catch (err) {
      setPrinterError(err instanceof Error ? err.message : "Error al limpiar el override");
    } finally {
      setSavingPrinter(null);
    }
  }

  const defaultPrinter = printerDefaults
    ? deriveEffectivePrinterTarget(null, printerDefaults)
    : null;

  if (error) return <div className="text-red-600">{error}</div>;
  if (!ops) return <div>Cargando…</div>;

  return (
    <>
      <section className="bg-white border rounded p-4 space-y-4">
        <h2 className="text-lg font-semibold">Configuración del negocio</h2>
        <p className="text-sm text-slate-500">
          Estos datos se usan en los mensajes del asistente y en la hoja impresa. Las notas del
          agente se suman a sus guardrails e instrucciones.
        </p>
        <form onSubmit={handleSaveBusiness} className="space-y-3">
          <div>
            <label className="block text-sm font-medium mb-1">Nombre del negocio</label>
            <input
              className="w-full border rounded p-2"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Nombre del dueño</label>
            <input
              className="w-full border rounded p-2"
              value={ownerName}
              onChange={(e) => setOwnerName(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Teléfono del negocio</label>
            <input
              className="w-full border rounded p-2"
              value={phoneE164}
              onChange={(e) => setPhoneE164(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">Dirección</label>
            <input
              className="w-full border rounded p-2"
              value={addressText}
              onChange={(e) => setAddressText(e.target.value)}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1">
              Notas para el agente (guardrails e instrucciones)
            </label>
            <textarea
              className="w-full border rounded p-2"
              rows={4}
              value={agentNotes}
              onChange={(e) => setAgentNotes(e.target.value)}
              placeholder="Ej.: No mencionar precios sin confirmar con el vendedor. El tomate perita se vende por kilo."
            />
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-brand-700 hover:bg-brand-900 text-white rounded disabled:opacity-50"
            >
              {saving ? "Guardando…" : "Guardar"}
            </button>
            {saved && <span className="text-green-600 text-sm">Guardado</span>}
            {business && (
              <span className="text-xs text-slate-400">
                Última actualización: {new Date(business.updatedAt).toLocaleString()}
              </span>
            )}
          </div>
        </form>
      </section>

      <section className="bg-white border rounded p-4 space-y-4">
        <div>
          <h2 className="text-lg font-semibold">Impresoras por sucursal</h2>
          <p className="text-sm text-slate-500">
            Cada sucursal usa el destino de .env hasta que se guarda un override. Podés usar una
            dirección TCP o usb; limpiar el override restaura el valor predeterminado.
          </p>
        </div>
        {printerError && <div className="text-red-600 text-sm">{printerError}</div>}
        {defaultPrinter && printerDefaults ? (
          <>
            <div className="rounded bg-slate-50 border p-3 text-sm space-y-1">
              <h3 className="font-medium">Predeterminada de la app principal</h3>
              <p>
                Dirección: <code>{defaultPrinter.address}</code> · Puerto:{" "}
                {defaultPrinter.port ?? "—"}
              </p>
              <p>
                Destino: <code>{defaultPrinter.target}</code>
              </p>
              <p className="text-slate-600">
                Origen: <strong>.env</strong>
              </p>
            </div>
            <div className="overflow-x-auto border rounded">
              <table className="w-full text-sm bg-white">
                <thead className="bg-slate-100">
                  <tr>
                    <th className="text-left p-2">Sucursal</th>
                    <th className="text-left p-2">Destino efectivo</th>
                    <th className="text-left p-2">Origen</th>
                    <th className="text-left p-2">Dirección</th>
                    <th className="text-left p-2">Puerto</th>
                    <th className="text-left p-2">Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {branches.map((branch) => {
                    const effective = deriveEffectivePrinterTarget(
                      branch.printerAddress,
                      printerDefaults,
                    );
                    const form = printerForms[branch.id] ?? { address: "", port: "" };
                    const formId = `printer-config-${branch.id}`;
                    const isUsb = form.address.trim().toLowerCase() === "usb";
                    return (
                      <tr key={branch.id} className="border-t align-top">
                        <td className="p-2 font-medium">{branch.shortName}</td>
                        <td className="p-2">
                          <code>{effective.target}</code>
                        </td>
                        <td className="p-2">{effective.source}</td>
                        <td className="p-2">
                          <input
                            form={formId}
                            aria-label={`Dirección de impresora para ${branch.shortName}`}
                            className="w-48 border rounded p-2"
                            placeholder="host o usb"
                            value={form.address}
                            onChange={(e) => {
                              setSavedPrinter(null);
                              setPrinterForms((current) => ({
                                ...current,
                                [branch.id]: { ...form, address: e.target.value },
                              }));
                            }}
                            required
                          />
                        </td>
                        <td className="p-2">
                          <input
                            form={formId}
                            aria-label={`Puerto de impresora para ${branch.shortName}`}
                            className="w-24 border rounded p-2 disabled:bg-slate-100"
                            type="number"
                            min={1}
                            max={65535}
                            placeholder="9100"
                            value={form.port}
                            onChange={(e) => {
                              setSavedPrinter(null);
                              setPrinterForms((current) => ({
                                ...current,
                                [branch.id]: { ...form, port: e.target.value },
                              }));
                            }}
                            disabled={isUsb}
                            required={!isUsb}
                          />
                        </td>
                        <td className="p-2">
                          <form
                            id={formId}
                            onSubmit={(e) => handleSavePrinter(e, branch)}
                            className="flex items-center gap-2"
                          >
                            <button
                              type="submit"
                              disabled={savingPrinter !== null}
                              className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-brand-700 hover:bg-brand-900 text-white font-medium disabled:opacity-50"
                            >
                              {savingPrinter === branch.id ? "Guardando…" : "Guardar"}
                            </button>
                            <button
                              type="button"
                              disabled={!branch.printerAddress || savingPrinter !== null}
                              onClick={() => handleClearPrinter(branch)}
                              className="text-xs px-2 py-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-brand-700 font-medium disabled:opacity-50"
                            >
                              Limpiar override
                            </button>
                            {savedPrinter === branch.id && (
                              <span className="text-green-600 text-xs">Guardado</span>
                            )}
                          </form>
                        </td>
                      </tr>
                    );
                  })}
                  {branches.length === 0 && (
                    <tr className="border-t">
                      <td colSpan={6} className="p-4 text-center text-slate-500">
                        No hay sucursales configuradas.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          !printerError && <p className="text-sm text-slate-500">Cargando impresoras…</p>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold mb-2">Agentes de impresión</h2>
        <table className="w-full text-sm bg-white border rounded">
          <thead className="bg-slate-100">
            <tr>
              <th className="text-left p-2">Sucursal</th>
              <th className="text-left p-2">Versión</th>
              <th className="text-left p-2">Último visto</th>
              <th className="text-left p-2">Impresora</th>
            </tr>
          </thead>
          <tbody>
            {ops.agents.map((a) => (
              <tr key={a.branchId} className="border-t">
                <td className="p-2">{a.branchId}</td>
                <td className="p-2">{a.version ?? "—"}</td>
                <td className="p-2">{a.lastSeen ? new Date(a.lastSeen).toLocaleString() : "—"}</td>
                <td className="p-2">{a.printerStatus ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section>
        <h2 className="text-lg font-semibold mb-2">Cola de impresión</h2>
        <pre className="bg-white border rounded p-4 text-sm">
          {JSON.stringify(ops.printQueue, null, 2)}
        </pre>
      </section>
      <p className="text-sm text-slate-500">
        Rotación de tokens y estado de proveedores (LLM, STT, WhatsApp) se gestionan por variables
        de entorno del servidor.
      </p>
    </>
  );
}

const CONFIG_TABS: ReadonlyArray<{ id: ConfigTab; label: string; to: string }> = [
  { id: "general", label: "General", to: "/config" },
  { id: "catalog", label: "Catálogo", to: "/config?tab=catalog" },
  { id: "branches", label: "Sucursales", to: "/config?tab=branches" },
  { id: "staff", label: "Personal", to: "/config?tab=staff" },
];

export function ConfigPage() {
  const [searchParams] = useSearchParams();
  const tab = parseConfigTab(searchParams.get("tab"));

  return (
    <div className="space-y-6">
      <nav className="flex flex-wrap gap-2" aria-label="Secciones de configuración">
        {CONFIG_TABS.map((item) => (
          <Link
            key={item.id}
            to={item.to}
            aria-current={tab === item.id ? "page" : undefined}
            className={`rounded-full border px-3 py-1.5 text-sm font-medium ${
              tab === item.id
                ? "border-brand-700 bg-brand-700 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {tab === "catalog" ? (
        <CatalogPage />
      ) : tab === "branches" ? (
        <BranchesPage />
      ) : tab === "staff" ? (
        <StaffPage />
      ) : (
        <GeneralConfigPanel />
      )}
    </div>
  );
}
