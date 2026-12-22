#!/usr/bin/env bash
set -euo pipefail

# Only codex-v tag pushes on main can advance stable. An older queued workflow must
# never move the channel backward, even when users explicitly rerun it.
[[ "${RELEASE_TAG:?}" =~ ^codex-v[0-9]+\.[0-9]+\.[0-9]+$ ]]
git merge-base --is-ancestor "${GITHUB_SHA:?}" origin/main
version="${RELEASE_TAG#codex-v}"
dist="dist-v$version"
(cd release && sha256sum -c SHA256SUMS)
market=$(mktemp -d)
tar -xf "release/broker-subagent-$version-marketplace.tar.gz" -C "$market"
test -f "$market/.agents/plugins/marketplace.json"
git config user.name 'github-actions[bot]'
git config user.email '41898282+github-actions[bot]@users.noreply.github.com'
tree=$(
  export GIT_DIR="$PWD/.git" GIT_WORK_TREE="$market" GIT_INDEX_FILE="$market.index"
  cd "$market"
  git read-tree --empty
  git add --force --all
  git write-tree
)
parents=()
if git rev-parse --verify --quiet origin/stable >/dev/null; then
  previous=$(git show origin/stable:packages/broker/plugin/broker-subagent/package.json | jq -r .version)
  hooks=packages/broker/plugin/broker-hooks
  last_hooks=$(git show "origin/stable:$hooks/package.json" | jq -r .version)
  next_hooks=$(jq -r .version "$market/$hooks/package.json")
  if [[ "$last_hooks" == "$next_hooks" ]]; then
    git diff --exit-code origin/stable "$tree" -- "$hooks"
  fi
  [[ "$(printf '%s\n' "$version" "$previous" | sort -V | tail -1)" == "$version" ]]
  parents=(-p origin/stable)
fi
if git rev-parse --verify --quiet "refs/tags/$dist" >/dev/null; then
  [[ "$(git rev-parse "$dist^{tree}")" == "$tree" ]]
  [[ "$(git rev-parse origin/stable)" == "$(git rev-parse "$dist^{commit}")" ]]
else
  commit=$(git commit-tree "$tree" "${parents[@]}" -m "Codex $version from $GITHUB_SHA")
  git push --atomic origin "$commit:refs/heads/stable" "$commit:refs/tags/$dist"
fi
if ! gh release view "$RELEASE_TAG" >/dev/null 2>&1; then
  gh release create "$RELEASE_TAG" --verify-tag --title "broker-subagent-$version" \
    --notes-file packages/broker/RELEASE.md release/*.tgz release/*.tar.gz release/SHA256SUMS release/install.mjs
fi
