import js from "@eslint/js";
import { defineConfig, globalIgnores } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
    globalIgnores(["dist", "coverage"]),
    js.configs.recommended,
    tseslint.configs.strictTypeChecked,
    tseslint.configs.stylisticTypeChecked,
    {
        languageOptions: {
            parserOptions: {
                projectService: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            "@typescript-eslint/consistent-type-imports": "error",
            "@typescript-eslint/switch-exhaustiveness-check": "error",
            "@typescript-eslint/restrict-template-expressions": ["error", { allowNumber: true }],
            "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
        },
    },
    {
        files: ["src/core/**/*.ts"],
        ignores: ["**/__tests__/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["**/app/**", "**/adapters/**", "**/ports/**", "**/lib/**", "**/scheduler/**"],
                            message: "core is pure: no I/O layers.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/ports/**/*.ts"],
        ignores: ["**/__tests__/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["**/app/**", "**/adapters/**"],
                            message: "Ports describe what app needs, not how adapters do it.",
                        },
                    ],
                },
            ],
        },
    },
    {
        files: ["src/app/**/*.ts"],
        ignores: ["**/__tests__/**"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    patterns: [
                        {
                            group: ["**/adapters/**"],
                            message: "app reaches adapters only through ports; compose.ts wires them.",
                        },
                    ],
                },
            ],
        },
    },
);
