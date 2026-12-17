import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { addFile, copyTree } from "./common.ts";
import { parseFrontmatter } from "../frontmatter.ts";
import { normalizeBundleName, normalizeVersion, truncateText } from "../normalize.ts";
import { normalizeBundlePath, readText, walkFiles } from "../paths.ts";
import { Reporter } from "../report.ts";
import { ImportError, type CanonicalBundleDraft, type ImportResult } from "../types.ts";

const CLAUDE_SKILL_EXTENSION_FIELDS = [
  "when_to_use",
  "argument-hint",
  "context",
  "agent",
  "hooks",
  "paths",
  "shell",
] as const;

interface SkillLocation {
  directory: string; // "" for a root-level SKILL.md
  name: string; // normalized skill name used for the target directory
  frontmatter: Record<string, unknown> | null;
  description?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Import an Agent Skill directory (one or more `SKILL.md` files).
 *
 * Layouts accepted:
 *  - `SKILL.md` at the root of the source directory (single skill)
 *  - several `<skill>/SKILL.md` directories below the source root
 */
export function importAgentSkills(root: string, rootLabel = basename(root)): ImportResult {
  const reporter = new Reporter({ format: "agent-skill", sourcePath: root });
  const { files, skipped } = walkFiles(root);
  for (const item of skipped) {
    reporter.warn("source-entry-skipped", `Skipped ${item.reason} entry: ${item.path}`, item.path);
  }

  const skillFiles = files.filter((file) => file === "SKILL.md" || file.endsWith("/SKILL.md"));
  if (skillFiles.length === 0) {
    throw new ImportError("No SKILL.md found in the source directory");
  }

  const locations: SkillLocation[] = [];
  const usedNames = new Map<string, number>();
  for (const skillFile of skillFiles) {
    const directory = skillFile === "SKILL.md" ? "" : skillFile.slice(0, -"/SKILL.md".length);
    const text = readText(root, skillFile);
    const parsed = parseFrontmatter(text);
    const folderName = directory ? directory.split("/").pop() ?? directory : rootLabel;
    if (parsed.error) {
      reporter.warn("skill-frontmatter-invalid", `Skill frontmatter: ${parsed.error}`, skillFile);
    } else if (!parsed.frontmatter) {
      reporter.warn("skill-frontmatter-missing", "SKILL.md has no YAML frontmatter", skillFile);
    }
    const fm = parsed.frontmatter;
    const rawName = typeof fm?.name === "string" && fm.name.trim() ? fm.name.trim() : folderName;
    if (!fm?.name) {
      reporter.warn("skill-name-missing", "SKILL.md frontmatter is missing name; using the folder name", skillFile);
    }
    if (!fm?.description) {
      reporter.warn("skill-description-missing", "SKILL.md frontmatter is missing description", skillFile);
    }
    let name = normalizeBundleName(rawName, "skill").name;
    if (name !== rawName) {
      reporter.adapted(skillFile, `skill directory name "${rawName}" -> "${name}"`);
    }
    const seen = usedNames.get(name) ?? 0;
    if (seen > 0) {
      name = `${name}-${seen + 1}`.slice(0, 64);
      reporter.warn("skill-name-collision", `Duplicate skill name "${rawName}"; renamed to "${name}"`, skillFile);
    }
    usedNames.set(name, seen + 1);
    locations.push({
      directory,
      name,
      frontmatter: isRecord(fm) ? fm : null,
      description: truncateText(fm?.description, 2000),
    });
  }

  const single = locations.length === 1;
  const sourceLabel = rootLabel || "agent-skills";
  const normalizedPackage = normalizeBundleName(single ? locations[0].name : sourceLabel, "skills");
  const packageTitle = single
    ? (typeof locations[0].frontmatter?.name === "string" && locations[0].frontmatter.name.trim()) || locations[0].name
    : sourceLabel;
  const version = normalizeVersion(undefined);
  if (version.warning) reporter.warn("version-missing", version.warning);

  const firstDescription = locations.find((location) => location.description)?.description;
  const draft: CanonicalBundleDraft = {
    format: "agent-skill",
    package: {
      name: normalizedPackage.name,
      title: packageTitle,
      ...(firstDescription
        ? {
            description: single
              ? firstDescription
              : `Agent Skills bundle (${locations.map((location) => location.name).join(", ")})`,
          }
        : {}),
      version: version.version,
      channel: "stable",
      installTarget: "slot",
      source: { format: "agent-skills", originalName: single ? packageTitle : sourceLabel },
    },
    files: [],
  };
  reporter.setPackage(draft.package);

  const accounted = new Set<string>();
  for (const location of locations) {
    const sourceDir = location.directory;
    const selected = sourceDir
      ? files.filter((file) => file === sourceDir || file.startsWith(`${sourceDir}/`))
      : files;
    if (!selected.includes(sourceDir ? `${sourceDir}/SKILL.md` : "SKILL.md")) {
      throw new ImportError(`Missing SKILL.md for skill "${location.name}"`);
    }
    const targetRoot = `.pi/skills/${location.name}`;
    if (sourceDir) {
      copyTree({
        root,
        files: selected,
        fromPrefix: sourceDir,
        toPrefix: targetRoot,
        kind: "skill",
        draft,
        reporter,
      });
    } else {
      for (const file of selected) {
        const mappedPath = normalizeBundlePath(`${targetRoot}/${file}`);
        addFile(draft, mappedPath, readFileSync(join(root, file)));
        reporter.mapped(file, mappedPath, "skill");
      }
    }
    for (const file of selected) accounted.add(file);

    for (const locationFile of selected) {
      if (!locationFile.endsWith("/SKILL.md") && locationFile !== "SKILL.md") continue;
      const parsed = parseFrontmatter(readText(root, locationFile));
      const fm = parsed.frontmatter;
      if (!fm) continue;
      const extensions = CLAUDE_SKILL_EXTENSION_FIELDS.filter((field) => field in fm);
      if (extensions.length > 0) {
        reporter.adapted(
          locationFile,
          `Claude-specific frontmatter preserved as-is (not portable): ${extensions.join(", ")}`,
        );
        reporter.warn(
          "skill-extension-fields-needs-review",
          `SKILL.md uses Claude-specific frontmatter fields: ${extensions.join(", ")}; review their behavior in pi-web`,
          locationFile,
          { fields: extensions },
        );
      }
      if ("allowed-tools" in fm) {
        reporter.info("skill-allowed-tools-preserved", "allowed-tools frontmatter was preserved", locationFile);
      }
    }
  }

  for (const file of files) {
    if (!accounted.has(file)) {
      reporter.unsupported(file, "unmapped file outside a skill directory");
    }
  }

  return { draft, report: reporter.finalize() };
}
