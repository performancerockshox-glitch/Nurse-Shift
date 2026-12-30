# Smart Nurse Roster — Production Dockerfile (Tier 6 SRE)
FROM node:22-alpine

ENV NODE_ENV=production \
    TZ=Asia/Bangkok \
    PORT=3210

WORKDIR /app

# ติดตั้งเฉพาะ production dependencies (pg)
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# คัดลอกซอร์สโค้ดระบบ (ไม่รวม .env, DB และไฟล์ PDPA ผ่าน .dockerignore)
COPY server.js ./
COPY src/ ./src/
COPY public/ ./public/
COPY schemas/ ./schemas/
COPY scripts/ ./scripts/

# สร้างโฟลเดอร์ข้อมูลและกำหนดสิทธิ์ Non-Root
RUN mkdir -p /app/data && chown -R node:node /app
USER node

EXPOSE 3210

HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=3 \
  CMD sh -c 'wget -qO- "http://127.0.0.1:${PORT:-3210}/api/health" || exit 1'

CMD ["node", "server.js"]
