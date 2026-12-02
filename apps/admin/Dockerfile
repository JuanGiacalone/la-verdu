# Build the La Verdu admin (Vite) and serve it with nginx.
# Build context must be the repository root.

FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/admin/package.json apps/admin/
# Install only the admin workspace.
#
# A plain `npm ci` here resolves all three workspaces (488 packages, including
# the API's native dependencies), which exhausts memory on the 1 vCPU / 1 GB
# staging VPS and aborts npm with "Exit handler never called!" mid-install.
# The admin has no @la-verdu/* dependency, so nothing else is needed to build it.
RUN npm ci --workspace @la-verdu/admin
COPY . .
RUN npm run build -w @la-verdu/admin

FROM nginx:alpine
COPY --from=build /app/apps/admin/dist /usr/share/nginx/html
COPY apps/admin/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]