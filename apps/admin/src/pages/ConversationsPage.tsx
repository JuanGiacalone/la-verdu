import type { FormEvent, KeyboardEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api/client.js";
import {
  getConversation,
  getOrder,
  listBranches,
  listConversations,
  listCustomers,
  listStaff,
  resolveConversation,
} from "../api/endpoints.js";
import type { Branch, Conversation, Customer, Order, Staff } from "../api/types.js";
import {
  filterConversationsByBranch,
  getConversationOrderId,
  resolveConversationBranchId,
} from "./conversationBranches.js";
import { startConversationPolling } from "./conversationPolling.js";
import { selectConversation } from "./conversationSelection.js";
import type { ConversationDetail } from "./conversationView.js";
import {
  actorTypeLabel,
  conversationStateLabel,
  filterConversations,
  getConversationContext,
  getConversationHeader,
  getConversationOrderSummary,
  getConversationPreview,
  getConversationRailTimestamp,
  getMessageText,
} from "./conversationView.js";
import "./conversations.css";

const railDateFormatter = new Intl.DateTimeFormat("es-AR", {
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});
const messageTimeFormatter = new Intl.DateTimeFormat("es-AR", {
  hour: "2-digit",
  minute: "2-digit",
});
const fullDateFormatter = new Intl.DateTimeFormat("es-AR", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTimestamp(value: string | null, formatter: Intl.DateTimeFormat): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : formatter.format(date);
}

export function ConversationsPage() {
  const [convs, setConvs] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<ConversationDetail | null>(null);
  const [query, setQuery] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [branchByConversationId, setBranchByConversationId] = useState<
    ReadonlyMap<string, string | null>
  >(new Map());
  const [activeBranch, setActiveBranch] = useState("all");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const [contextOpen, setContextOpen] = useState(false);
  const requestedIdRef = useRef<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const customersRef = useRef<Customer[]>([]);
  const staffRef = useRef<Staff[]>([]);
  const orderCacheRef = useRef<Map<string, Order | null>>(new Map());
  const selectedId = selected?.id;
  const selectedMessageCount = selected?.messages.length ?? 0;

  async function buildBranchMap(rows: Conversation[]) {
    const orderIds = [
      ...new Set(rows.map(getConversationOrderId).filter((id): id is string => Boolean(id))),
    ];
    await Promise.all(
      orderIds
        .filter((id) => !orderCacheRef.current.has(id))
        .map(async (id) => {
          try {
            orderCacheRef.current.set(id, await getOrder(id));
          } catch {
            orderCacheRef.current.set(id, null);
          }
        }),
    );

    const customers = new Map(
      customersRef.current.map((customer) => [customer.phoneE164, customer]),
    );
    const staffMembers = new Map(staffRef.current.map((member) => [member.phoneE164, member]));
    return new Map(
      rows.map((conversation) => {
        const orderId = getConversationOrderId(conversation);
        return [
          conversation.id,
          resolveConversationBranchId({
            conversation,
            order: orderId ? (orderCacheRef.current.get(orderId) ?? null) : null,
            customer: customers.get(conversation.phoneE164),
            staff: staffMembers.get(conversation.phoneE164),
          }),
        ] as const;
      }),
    );
  }

  async function load() {
    const [rows, branchRows, customerRows, staffRows] = await Promise.all([
      listConversations(),
      listBranches(),
      listCustomers(),
      listStaff(),
    ]);
    customersRef.current = customerRows;
    staffRef.current = staffRows;
    setBranches(branchRows.filter((branch) => branch.active));
    setConvs(rows);
    setBranchByConversationId(await buildBranchMap(rows));
  }

  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const [, nextSelected] = await Promise.all([
          load(),
          selectedId ? getConversation(selectedId) : Promise.resolve(null),
        ]);
        if (!active) return;
        if (nextSelected) setSelected(nextSelected as ConversationDetail);
        setError(null);
      } catch (e) {
        if (active) {
          setError(e instanceof Error ? e.message : "No se pudo actualizar la conversación.");
        }
      } finally {
        if (active) setLoading(false);
      }
    }

    const stopPolling = startConversationPolling(refresh);
    return () => {
      active = false;
      stopPolling();
    };
  }, [selectedId]);

  useEffect(() => {
    const messages = messagesRef.current;
    if (messages) messages.scrollTop = messages.scrollHeight;
  }, [selectedId, selectedMessageCount]);

  async function open(id: string, resetComposer = true) {
    requestedIdRef.current = id;
    setOpeningId(id);
    setError(null);
    if (resetComposer && selectedId !== id) setReply("");

    try {
      const detail = (await getConversation(id)) as ConversationDetail;
      const requestedId = requestedIdRef.current;
      setSelected((current) => selectConversation(current, detail, requestedId));
      if (requestedId === id) setOpeningId(null);
    } catch (e) {
      if (requestedIdRef.current === id) {
        setError(e instanceof Error ? e.message : "No se pudo abrir la conversación.");
        setOpeningId(null);
      }
    }
  }

  async function handleResolve() {
    if (!selected || resolvingId === selected.id) return;
    const conversationId = selected.id;
    setResolvingId(conversationId);
    setError(null);

    try {
      await resolveConversation(conversationId);
      await load();
      if (requestedIdRef.current === conversationId) await open(conversationId, false);
    } catch (e) {
      if (requestedIdRef.current === conversationId) {
        setError(e instanceof Error ? e.message : "No se pudo resolver la conversación.");
      }
    } finally {
      setResolvingId((current) => (current === conversationId ? null : current));
    }
  }

  async function handleReply(e: FormEvent) {
    e.preventDefault();
    const text = reply.trim();
    if (!selected || !text || sendingId === selected.id || selected.state === "CLOSED") return;

    const conversationId = selected.id;
    setSendingId(conversationId);
    setError(null);

    try {
      await apiFetch(`/admin/conversations/${conversationId}/reply`, {
        method: "POST",
        body: JSON.stringify({ text }),
      });
      if (requestedIdRef.current === conversationId) {
        setReply("");
        await open(conversationId, false);
      }
    } catch (e) {
      if (requestedIdRef.current === conversationId) {
        setError(e instanceof Error ? e.message : "No se pudo enviar la respuesta.");
      }
    } finally {
      setSendingId((current) => (current === conversationId ? null : current));
    }
  }

  const branchTabs = [
    { id: "all", label: "Todas" },
    ...branches.map((branch) => ({
      id: branch.id,
      label: branch.fullName || branch.shortName,
    })),
    { id: "unknown", label: "Sin sucursal" },
  ];
  const activeBranchLabel = branchTabs.find((tab) => tab.id === activeBranch)?.label ?? "Todas";
  const filteredConvs = filterConversationsByBranch(
    filterConversations(convs, query),
    activeBranch,
    branchByConversationId,
  );
  const activeId = openingId ?? selectedId ?? null;
  const openingAnother = Boolean(openingId && openingId !== selectedId);
  const visibleSelected = openingAnother ? null : selected;
  const context = visibleSelected ? getConversationContext(visibleSelected) : null;
  const isSending = Boolean(visibleSelected && sendingId === visibleSelected.id);
  const isResolving = Boolean(visibleSelected && resolvingId === visibleSelected.id);
  const isClosed = visibleSelected?.state === "CLOSED";
  const selectedBranchId = visibleSelected
    ? branchByConversationId.get(visibleSelected.id)
    : undefined;
  const selectedBranch = branches.find((branch) => branch.id === selectedBranchId);
  const selectedOrderId = visibleSelected ? getConversationOrderId(visibleSelected) : null;
  const selectedOrder = selectedOrderId ? orderCacheRef.current.get(selectedOrderId) : null;
  const selectedOrderBranch = branches.find(
    (branch) =>
      branch.id === (selectedOrder?.fulfillingBranchId ?? selectedOrder?.preferredBranchId),
  );
  const orderSummary = selectedOrder
    ? getConversationOrderSummary(selectedOrder, {
        branchName: selectedOrderBranch?.fullName || selectedOrderBranch?.shortName,
      })
    : null;
  const header = visibleSelected
    ? getConversationHeader(visibleSelected, {
        staffName: staffRef.current.find((member) => member.phoneE164 === visibleSelected.phoneE164)
          ?.name,
        branchName: selectedBranch?.fullName || selectedBranch?.shortName,
      })
    : null;

  function chooseBranch(id: string) {
    setActiveBranch(id);
    const next = filterConversationsByBranch(
      filterConversations(convs, query),
      id,
      branchByConversationId,
    )[0];
    if (next) {
      void open(next.id);
      return;
    }
    requestedIdRef.current = null;
    setOpeningId(null);
    setSelected(null);
    setReply("");
  }

  function handleBranchKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = branchTabs.findIndex((tab) => tab.id === activeBranch);
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = branchTabs[(index + offset + branchTabs.length) % branchTabs.length];
    if (next) chooseBranch(next.id);
  }

  return (
    <div className="conversations-page">
      {error && (
        <div className="conversations-error" role="alert">
          {error}
        </div>
      )}

      <div className="conversation-branch-header">
        <span className="conversation-branch-label">Sucursal</span>
        <div
          className="conversation-branch-tabs"
          role="tablist"
          aria-label="Filtrar conversaciones por sucursal"
          onKeyDown={handleBranchKeys}
        >
          {branchTabs.map((tab) => {
            const active = tab.id === activeBranch;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                className="conversation-branch-tab"
                aria-selected={active}
                aria-controls="conversation-list"
                tabIndex={active ? 0 : -1}
                onClick={() => chooseBranch(tab.id)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
        <button
          type="button"
          className="conversation-button conversation-context-toggle"
          aria-expanded={contextOpen}
          aria-controls={contextOpen ? "conversation-context" : undefined}
          onClick={() => setContextOpen((current) => !current)}
        >
          {contextOpen ? "Ocultar contexto" : "Ver contexto"}
        </button>
      </div>

      <div className={`conversations-workspace${contextOpen ? " has-context" : ""}`}>
        <section className="conversation-panel conversation-rail" aria-label="Conversaciones">
          <div className="conversation-panel-head">
            <h2>Bandeja</h2>
            <span className="conversation-count" role="status">
              {filteredConvs.length} de {convs.length}
            </span>
          </div>
          <div className="conversation-search">
            <label className="conversation-sr-only" htmlFor="conversation-query">
              Buscar por nombre, teléfono, tipo o estado
            </label>
            <input
              id="conversation-query"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por nombre, teléfono, tipo o estado"
              autoComplete="off"
            />
          </div>
          <div
            className="conversation-list"
            id="conversation-list"
            role="tabpanel"
            aria-label={`Conversaciones de ${activeBranchLabel}`}
          >
            {loading && convs.length === 0 ? (
              <p className="conversation-empty">Cargando…</p>
            ) : filteredConvs.length === 0 ? (
              <p className="conversation-empty">
                {convs.length === 0
                  ? "Todavía no hay conversaciones."
                  : "Sin coincidencias. Probá otro nombre, teléfono, tipo o estado."}
              </p>
            ) : (
              filteredConvs.map((conversation) => {
                const isActive = activeId === conversation.id;
                const detailPreview =
                  selected?.id === conversation.id && !openingAnother
                    ? getConversationContext(selected).lastMessageText
                    : null;
                const preview = detailPreview ?? getConversationPreview(conversation);
                const title = getConversationHeader(conversation).title;
                const railTimestamp = getConversationRailTimestamp(conversation);
                return (
                  <button
                    key={conversation.id}
                    type="button"
                    className={`conversation-row${isActive ? " is-selected" : ""}`}
                    onClick={() => void open(conversation.id)}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={`Abrir conversación con ${title}, ${conversationStateLabel(conversation.state)}`}
                  >
                    <span className="conversation-avatar" aria-hidden="true">
                      {conversation.actorType === "STAFF" ? "PS" : "CL"}
                    </span>
                    <span className="conversation-row-main">
                      <span className="conversation-row-topline">
                        <strong>{title}</strong>
                        <time dateTime={railTimestamp ?? undefined}>
                          {formatTimestamp(railTimestamp, railDateFormatter)}
                        </time>
                      </span>
                      <span className="conversation-preview">
                        {preview ?? "Abrí para ver los mensajes"}
                      </span>
                      <span className="conversation-row-meta">
                        <span>{actorTypeLabel(conversation.actorType)}</span>
                        <span
                          className={`conversation-status conversation-status--${conversation.state.toLowerCase()}`}
                        >
                          {conversationStateLabel(conversation.state)}
                        </span>
                      </span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </section>

        <section
          className="conversation-panel conversation-thread"
          aria-label="Conversación abierta"
        >
          {openingAnother ? (
            <div className="conversation-empty conversation-empty--thread">
              Cargando conversación…
            </div>
          ) : !visibleSelected ? (
            <div className="conversation-empty conversation-empty--thread">
              <span className="conversation-empty-mark" aria-hidden="true">
                LV
              </span>
              <h2>Elegí una conversación</h2>
              <p>El hilo se muestra acá.</p>
            </div>
          ) : (
            <>
              <div className="conversation-thread-head">
                <div>
                  <h2>{header?.title ?? visibleSelected.phoneE164}</h2>
                  <p>
                    {header?.detail && <span>{header.detail}</span>}
                    {header?.detail && <span aria-hidden="true">·</span>}
                    <span>{actorTypeLabel(visibleSelected.actorType)}</span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`conversation-status conversation-status--${visibleSelected.state.toLowerCase()}`}
                    >
                      {conversationStateLabel(visibleSelected.state)}
                    </span>
                  </p>
                </div>
                {visibleSelected.state === "ESCALATED" && (
                  <button
                    type="button"
                    className="conversation-button conversation-button--primary"
                    onClick={() => void handleResolve()}
                    disabled={isResolving}
                    aria-label={`Resolver conversación con ${visibleSelected.phoneE164}`}
                  >
                    {isResolving ? "Resolviendo…" : "Resolver"}
                  </button>
                )}
              </div>

              <div
                ref={messagesRef}
                className="conversation-messages"
                role="log"
                aria-live="polite"
                aria-relevant="additions text"
                aria-label={`Mensajes de ${visibleSelected.phoneE164}`}
              >
                {visibleSelected.messages.length === 0 ? (
                  <p className="conversation-empty">Esta conversación todavía no tiene mensajes.</p>
                ) : (
                  visibleSelected.messages.map((message) => {
                    const outbound = message.direction === "OUTBOUND";
                    return (
                      <article
                        key={message.id}
                        className={`conversation-message${outbound ? " is-outbound" : ""}`}
                        aria-label={outbound ? "Mensaje enviado" : "Mensaje recibido"}
                      >
                        <p>{getMessageText(message)}</p>
                        <time dateTime={message.createdAt}>
                          {formatTimestamp(message.createdAt, messageTimeFormatter)}
                        </time>
                      </article>
                    );
                  })
                )}
              </div>

              <form className="conversation-composer" onSubmit={handleReply}>
                <label className="conversation-sr-only" htmlFor="conversation-reply">
                  Responder a {visibleSelected.phoneE164}
                </label>
                <textarea
                  id="conversation-reply"
                  rows={1}
                  value={reply}
                  onChange={(event) => setReply(event.target.value)}
                  placeholder={isClosed ? "La conversación está cerrada" : "Escribí una respuesta…"}
                  disabled={isSending || isClosed}
                />
                <button
                  type="submit"
                  className="conversation-button conversation-button--primary"
                  disabled={isSending || isClosed || !reply.trim()}
                >
                  {isSending ? "Enviando…" : "Enviar"}
                </button>
              </form>
            </>
          )}
        </section>

        {contextOpen && (
          <aside
            id="conversation-context"
            className="conversation-panel conversation-context"
            aria-label="Contexto de la conversación"
          >
            <div className="conversation-panel-head">
              <h2>Contexto</h2>
            </div>
            <div className="conversation-context-body">
              {openingAnother ? (
                <p className="conversation-empty">Cargando contexto…</p>
              ) : !visibleSelected || !context ? (
                <p className="conversation-empty">
                  Seleccioná una conversación para ver su contexto.
                </p>
              ) : (
                <>
                  <section>
                    <h3>{context.actorLabel}</h3>
                    <div className="conversation-identity">
                      <span className="conversation-avatar" aria-hidden="true">
                        {visibleSelected.actorType === "STAFF" ? "PS" : "CL"}
                      </span>
                      <div>
                        <strong>{header?.title ?? visibleSelected.phoneE164}</strong>
                        {header?.detail && <span>{header.detail}</span>}
                      </div>
                    </div>
                  </section>
                  <section>
                    <h3>Estado</h3>
                    <dl className="conversation-facts">
                      <dt>Tipo</dt>
                      <dd>{context.actorLabel}</dd>
                      <dt>Hilo</dt>
                      <dd>{context.stateLabel}</dd>
                      <dt>{context.lastMessageLabel}</dt>
                      <dd>
                        {context.lastMessageAt
                          ? formatTimestamp(context.lastMessageAt, fullDateFormatter)
                          : "Sin mensajes"}
                      </dd>
                    </dl>
                    {context.lastMessageText && (
                      <blockquote className="conversation-last-message">
                        {context.lastMessageText}
                      </blockquote>
                    )}
                  </section>
                  <section>
                    <h3>Pedidos recientes</h3>
                    {orderSummary ? (
                      <dl className="conversation-facts">
                        <dt>Pedido</dt>
                        <dd>#{orderSummary.orderNumber}</dd>
                        <dt>Estado</dt>
                        <dd>{orderSummary.status}</dd>
                        <dt>Sucursal</dt>
                        <dd>{orderSummary.branchName}</dd>
                        <dt>Dirección</dt>
                        <dd>{orderSummary.address}</dd>
                      </dl>
                    ) : (
                      <p className="conversation-unavailable">{context.orderAvailability}</p>
                    )}
                  </section>
                  <section>
                    <h3>Nota interna</h3>
                    <p className="conversation-unavailable">{context.noteAvailability}</p>
                  </section>
                </>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  );
}
