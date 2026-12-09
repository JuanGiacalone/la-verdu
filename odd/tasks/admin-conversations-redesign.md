# Admin conversations redesign

Implements the selected “Hilo con contexto” direction for the admin `/conversations` page.
Visual spec: `design/admin-conversations/03-thread-context.html`; token source: `design/system.md`.

## Specs

S1. "I cant change between chats"
S2. "I would like a deep redisign using Astryx that is already installed"
S3. "here is a repo with the UI style I want: https://github.com/jazimabbas/whatsapp-web-ui"
S4. "saquemos esto y hagamos la experiencia mas full screen y simulando whatsapp web aun mas"
S5. "que diga ultimo mensaje"

## Tasks

- T1 (S1): Keep chat switching correct in the redesigned UI — route: inline — commit: pending
- T2 (S2, S4): Build the full-screen WhatsApp-like shell with Astryx and Mercado fresco tokens — route: inline — commit: pending
- T3 (S2, S3): Build the conversation rail with search, selection and unread/escalation states — route: inline — commit: pending
- T4 (S2, S3): Build the thread panel with message bubbles, resolve and reply composer — route: inline — commit: pending
- T5 (S2, S5): Build the context rail with customer, state, orders and “Último mensaje” — route: inline — commit: pending
- T6 (S1-S5): Add tests and run focused/full checks — route: inline — commit: pending

## Log

L1: We need to also work on the /conversations page on the admin interface, I cant change between chats and I would like a deep redisign using Astryx that is already installed. here is a repo with the UI style I want: https://github.com/jazimabbas/whatsapp-web-ui
L2: User selected “03 · Hilo con contexto” from the three artboards in `design/admin-conversations/`.
L3: Canvas comment afi0jd0z: "saquemos esto y hagamos la experiencia mas full screen y simulando whatsapp web aun mas"
L4: Canvas comment f78gwpp9: "que diga ultimo mensaje"
L5: Prior switching defect was fixed in `apps/admin/src/pages/ConversationsPage.tsx` through `selectConversation` and covered by `apps/admin/test/conversationSelection.test.ts` before this feature was tracked.
