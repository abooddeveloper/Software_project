FROM node:24-alpine
WORKDIR /app
COPY package.json server.js ./
ENV PORT=4001
EXPOSE 4001
USER node
CMD ["node", "server.js"]
