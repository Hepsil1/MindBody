# Thin deploy Dockerfile for Coolify. The real build happens on GitHub Actions
# (.github/workflows/image.yml, free for this public repo) and is published as
# ghcr.io/hepsil1/mindbody. Coolify only has to pull it — a deploy takes
# seconds instead of 5–20 minutes, whether or not the server's build cache is warm.
#
# `npm run deploy:coolify` waits for the image of the pushed commit before it
# asks Coolify to deploy, so :latest is always the commit you just pushed.
FROM ghcr.io/hepsil1/mindbody:latest
