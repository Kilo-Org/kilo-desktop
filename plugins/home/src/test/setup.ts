import { beforeEach } from "vitest";
import { page } from "vitest/browser";

import "./globals.css";

beforeEach(() => page.viewport(1280, 800));
