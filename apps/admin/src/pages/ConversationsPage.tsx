import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { apiFetch } from "../api/client.js";
import { getConversation, listConversations, resolveConversation } from "../api/endpoints.js";
import type { Conversation } from "../api/types.js";
import { startConversationPolling } from "./conversationPolling.js";
import { selectConversation } from "./conversationSelection.js";
import type { ConversationDetail } from "./conversationView.js";
import {
  actorTypeLabel,
  conversationStateLabel,
  filterConversations,
  getConversationContext,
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
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [reply, setReply] = useState("");
  const requestedIdRef = useRef<string | null>(null);
  const messagesRef = useRef<HTMLDivElement>(null);
  const selectedId = selected?.id;
  const selectedMessageCount = selected?.messages.length ?? 0;

  async function load() {
    try {
      setConvs(await listConversations());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudieron cargar las conversaciones.");
    }
  }

  useEffect(() => {
    let active = true;

    async function refresh() {
      try {
        const [nextConversations, nextSelected] = await Promise.all([
          listConversations(),
          selectedId ? getConversation(selectedId) : Promise.resolve(null),
        ]);
        if (!active) return;
        setConvs(nextConversations);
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

  const filteredConvs = filterConversations(convs, query);
  const activeId = openingId ?? selectedId ?? null;
  const openingAnother = Boolean(openingId && openingId !== selectedId);
  const visibleSelected = openingAnother ? null : selected;
  const context = visibleSelected ? getConversationContext(visibleSelected) : null;
  const isSending = Boolean(visibleSelected && sendingId === visibleSelected.id);
  const isResolving = Boolean(visibleSelected && resolvingId === visibleSelected.id);
  const isClosed = visibleSelected?.state === "CLOSED";

  return (
    <div className="conversations-page">
      {error && (
        <div className="conversations-error" role="alert">
          {error}
        </div>
      )}

      <div className="conversations-workspace">
        <section className="conversation-panel conversation-rail" aria-label="Conversaciones">
          <div className="conversation-panel-head">
            <h2>Bandeja</h2>
            <span className="conversation-count" role="status">
              {filteredConvs.length} de {convs.length}
            </span>
          </div>
          <div className="conversation-search">
            <label className="conversation-sr-only" htmlFor="conversation-query">
              Buscar por teléfono, tipo o estado
            </label>
            <input
              id="conversation-query"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Buscar por teléfono, tipo o estado"
              autoComplete="off"
            />
          </div>
          <div className="conversation-list">
            {loading && convs.length === 0 ? (
              <p className="conversation-empty">Cargando…</p>
            ) : filteredConvs.length === 0 ? (
              <p className="conversation-empty">
                {convs.length === 0
                  ? "Todavía no hay conversaciones."
                  : "Sin coincidencias. Probá otro teléfono, tipo o estado."}
              </p>
            ) : (
              filteredConvs.map((conversation) => {
                const isActive = activeId === conversation.id;
                const preview =
                  selected?.id === conversation.id && !openingAnother
                    ? getConversationContext(selected).lastMessageText
                    : null;
                return (
                  <button
                    key={conversation.id}
                    type="button"
                    className={`conversation-row${isActive ? " is-selected" : ""}`}
                    onClick={() => void open(conversation.id)}
                    aria-current={isActive ? "true" : undefined}
                    aria-label={`Abrir conversación con ${conversation.phoneE164}, ${conversationStateLabel(conversation.state)}`}
                  >
                    <span className="conversation-avatar" aria-hidden="true">
                      {conversation.actorType === "STAFF" ? "PS" : "CL"}
                    </span>
                    <span className="conversation-row-main">
                      <span className="conversation-row-topline">
                        <strong>{conversation.phoneE164}</strong>
                        <time dateTime={conversation.lastInboundAt ?? undefined}>
                          {formatTimestamp(conversation.lastInboundAt, railDateFormatter)}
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
              <p>El hilo y su contexto se muestran acá.</p>
            </div>
          ) : (
            <>
              <div className="conversation-thread-head">
                <div>
                  <h2>{visibleSelected.phoneE164}</h2>
                  <p>
                    {actorTypeLabel(visibleSelected.actorType)} ·{" "}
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

        <aside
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
                      <strong>{visibleSelected.phoneE164}</strong>
                      <span>Nombre no disponible</span>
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
                  <p className="conversation-unavailable">{context.orderAvailability}</p>
                </section>
                <section>
                  <h3>Nota interna</h3>
                  <p className="conversation-unavailable">{context.noteAvailability}</p>
                </section>
              </>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
