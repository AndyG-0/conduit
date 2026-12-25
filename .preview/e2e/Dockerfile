# The preview e2e gate (see .preview/preview.toml `e2e`): claude-queue builds this
# with the preview and runs `npx playwright test` once after the seed. The image
# tag must match the exact @playwright/test version in package.json.
FROM mcr.microsoft.com/playwright:v1.63.0-noble
WORKDIR /e2e
# No lockfile: @playwright/test is pinned exactly and pins its only runtime
# dependency (playwright -> playwright-core) exactly too, so this resolves the
# same tree every time.
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY playwright.config.ts ./
COPY tests ./tests
RUN chown -R pwuser:pwuser /e2e
USER pwuser
CMD ["npx", "playwright", "test"]
