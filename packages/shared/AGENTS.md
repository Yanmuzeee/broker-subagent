# Shared modules

- Keep batch validation and role restrictions in `coordination/handoff.ts`, scheduling in `coordination/schedule.ts` and paged delivery in `coordination/reports.ts`.
- Never let a dependency release or scheduler result grant host permissions. Use an isolated report store per controller.

- Keep `images/image-cache.ts` and `images/image-fields.ts` independent of host APIs, routes, session state, filesystem paths and credentials.
- Replace only standard image fields. Only an explicit v1 cache miss permits replay. Keep the original request available through response headers.
