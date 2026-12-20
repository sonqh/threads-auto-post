FROM docker.io/library/node:24-alpine AS builder

WORKDIR /app
COPY shared ./shared

# Copy package files (root and workspace)
COPY package.json package-lock.json tsconfig.json ./
COPY apps/frontend/package.json ./apps/frontend/

# Install dependencies
RUN npm ci --workspace=@thread-auto-post/frontend

# Copy source code
COPY apps/frontend ./apps/frontend

# Build the frontend
RUN npm run build --workspace=@thread-auto-post/frontend

# Production stage
FROM docker.io/library/nginx:alpine

# Copy nginx config
COPY apps/frontend/nginx.conf /etc/nginx/nginx.conf

# Copy built app from builder
COPY --from=builder /app/apps/frontend/dist /usr/share/nginx/html

EXPOSE 3000

CMD ["nginx", "-g", "daemon off;"]
