#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const opmlPath = path.join(rootDir, "public/my-subscriptions.opml");
const markdownPath = path.join(rootDir, "src/contents/pages/n-subscriptions.md");

const XML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(value) {
  return value.replace(
    /&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g,
    (match, entity) => {
      if (entity.startsWith("#")) {
        const isHex = entity[1].toLowerCase() === "x";
        const codePoint = Number.parseInt(
          entity.slice(isHex ? 2 : 1),
          isHex ? 16 : 10
        );
        return Number.isNaN(codePoint)
          ? match
          : String.fromCodePoint(codePoint);
      }
      return XML_ENTITIES[entity] ?? match;
    }
  );
}

function parseAttributes(raw) {
  const attributes = {};
  const attributePattern =
    /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = attributePattern.exec(raw)) !== null) {
    attributes[match[1]] = decodeXml(match[2] ?? match[3] ?? "");
  }
  return attributes;
}

function parseOpml(xml) {
  const roots = [];
  const stack = [];
  const tokenPattern =
    /<outline\b((?:[^>"']|"[^"]*"|'[^']*')*)>|<\/outline\s*>/g;
  let match;

  while ((match = tokenPattern.exec(xml)) !== null) {
    if (match[0].startsWith("</")) {
      stack.pop();
      continue;
    }

    let rawAttributes = match[1];
    const selfClosing = /\/\s*$/.test(rawAttributes);
    if (selfClosing) {
      rawAttributes = rawAttributes.replace(/\/\s*$/, "");
    }

    const node = {
      attributes: parseAttributes(rawAttributes),
      children: [],
    };

    if (stack.length > 0) {
      stack[stack.length - 1].children.push(node);
    } else {
      roots.push(node);
    }

    if (!selfClosing) {
      stack.push(node);
    }
  }

  return roots;
}

function isFeed(node) {
  return Boolean(node.attributes.htmlUrl || node.attributes.xmlUrl);
}

function hasFeeds(node) {
  return isFeed(node) || node.children.some(hasFeeds);
}

function toFeed(node) {
  const { htmlUrl, xmlUrl } = node.attributes;
  return {
    title: node.attributes.text || node.attributes.title || xmlUrl || htmlUrl,
    htmlUrl,
    xmlUrl,
  };
}

function shuffle(items) {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function escapeMarkdownText(text) {
  return text.replace(/([\\[\]])/g, "\\$1");
}

function formatUrl(url) {
  return url.replace(/ /g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");
}

function formatFeed(feed) {
  const links = [];
  if (feed.htmlUrl) {
    links.push(`[主页](${formatUrl(feed.htmlUrl)})`);
  }
  if (feed.xmlUrl) {
    links.push(`[RSS/Atom](${formatUrl(feed.xmlUrl)})`);
  }
  return `- **${escapeMarkdownText(feed.title)}** ${links.join(" | ")}`;
}

function formatChineseDate(date) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const getPart = type =>
    parts.find(part => part.type === type)?.value ?? "";
  return `${getPart("year")} 年 ${getPart("month")} 月 ${getPart("day")} 日`;
}

function renderGroup(node, level) {
  const title =
    node.attributes.text || node.attributes.title || "未分类";
  const directFeeds = shuffle(
    node.children.filter(isFeed).map(toFeed)
  );
  const childGroups = node.children.filter(
    child => !isFeed(child) && hasFeeds(child)
  );

  const parts = [];
  if (directFeeds.length > 0) {
    parts.push(directFeeds.map(formatFeed).join("\n"));
  }
  for (const child of childGroups) {
    parts.push(renderGroup(child, level + 1));
  }
  if (parts.length === 0) {
    return "";
  }

  return `${"#".repeat(level)} ${escapeMarkdownText(title)}\n\n${parts.join("\n\n")}`;
}

function buildMarkdown(existing, roots, now) {
  const headingIndex = existing.search(/^## /m);
  let header =
    headingIndex === -1 ? existing.trimEnd() : existing.slice(0, headingIndex).trimEnd();
  const date = formatChineseDate(now);
  if (/^_最后更新于 .*。_$/m.test(header)) {
    header = header.replace(/^_最后更新于 .*。_$/m, `_最后更新于 ${date}。_`);
  } else {
    header = header.replace(
      /^(---\n[\s\S]*?\n---)\n?/,
      `$1\n\n_最后更新于 ${date}。_\n`
    );
  }

  const sections = roots
    .filter(root => !isFeed(root) && hasFeeds(root))
    .map(root => renderGroup(root, 2));
  const looseFeeds = shuffle(roots.filter(isFeed).map(toFeed));
  if (looseFeeds.length > 0) {
    sections.unshift(
      `## 未分类\n\n${looseFeeds.map(formatFeed).join("\n")}`
    );
  }

  return `${header}\n\n${sections.join("\n\n")}\n`;
}

const [opml, existing] = await Promise.all([
  readFile(opmlPath, "utf8"),
  readFile(markdownPath, "utf8"),
]);
const markdown = buildMarkdown(existing, parseOpml(opml), new Date());
await writeFile(markdownPath, markdown, "utf8");
