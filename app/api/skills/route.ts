import { NextRequest, NextResponse } from "next/server";
import { Types } from "mongoose";
import { connectDB } from "@/lib/mongodb";
import Skill from "@/lib/models/Skill";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const DEFAULT_CATEGORIES: Record<string, Record<string, string[]>> = {

    // ==========================================
    // HUBSPOT
    // ==========================================

        HubSpot: {
            'CRM setup & migration': [
                'crm setup',
                'migration',
                'pipeline',
                'custom properties',
                'data hygiene'
            ],
            'Automation & workflows': [
                'workflow',
                'automation',
                'lead scoring',
                'lead routing'
            ],
            'API & integrations': [
                'api',
                'webhook',
                'integration',
                'sync'
            ],
            'Email & lead generation': [
                'email marketing',
                'lead generation',
                'sequence',
                'nurtur',
                'campaign'
            ],
            'Reporting & analytics': [
                'reporting',
                'dashboard',
                'attribution',
                'analytics'
            ],
            'CMS & landing pages': [
                'landing page',
                'cms',
                'hubspot website'
            ]
        },


        // ==========================================
        // N8N
        // ==========================================

        n8n: {
            'AI agents': [
                'ai agent',
                'llm',
                'openai',
                'rag'
            ],
            'API integration': [
                'api',
                'webhook',
                'http request'
            ],
            'CRM automation': [
                'crm',
                'hubspot',
                'salesforce'
            ],
            'Lead generation': [
                'lead generation',
                'outreach',
                'enrichment'
            ],
            'Document processing': [
                'document',
                'pdf',
                'ocr'
            ]
        },


        // ==========================================
        // GOHIGHLEVEL
        // ==========================================

        GoHighLevel: {
            'Funnels & websites': [
                'funnel',
                'landing page',
                'website'
            ],
            'CRM & workflows': [
                'crm',
                'workflow',
                'automation'
            ],
            'AI voice agents': [
                'voice agent',
                'voice ai',
                'retell',
                'vapi'
            ],
            'Snapshots & SaaS': [
                'snapshot',
                'saas',
                'sub-account'
            ]
        },


        // ==========================================
        // MAKE.COM
        // ==========================================

        'Make.com': {
            'API & webhooks': [
                'api',
                'webhook'
            ],
            'Data synchronization': [
                'sync',
                'data mapping'
            ],
            'CRM automation': [
                'crm',
                'hubspot'
            ],
            'AI workflows': [
                'ai',
                'openai',
                'llm'
            ]
        },


        // ==========================================
        // WIX STUDIO
        // ==========================================

        'Wix Studio': {
            'Responsive design': [
                'responsive',
                'design',
                'redesign'
            ],
            'Velo development': [
                'velo',
                'custom code',
                'javascript'
            ],
            'CMS': [
                'cms',
                'dynamic page',
                'collection'
            ],
            'E-commerce': [
                'ecommerce',
                'e-commerce',
                'store'
            ],
            'Integrations': [
                'api',
                'integration'
            ]
        },


        // ==========================================
        // WEBFLOW
        // ==========================================

        Webflow: {
            'Design & development': [
                'design',
                'figma',
                'development'
            ],
            'CMS': [
                'cms',
                'collection'
            ],
            'Animations': [
                'animation',
                'interaction',
                'gsap'
            ],
            'Custom code & integration': [
                'custom code',
                'api',
                'integration',
                'memberstack'
            ],
            'Finsweet': [
                'finsweet'
            ]
        },


        // ==========================================
        // SHOPIFY
        // ==========================================

        Shopify: {
            'Theme & Liquid': [
                'theme',
                'liquid'
            ],
            'Store design': [
                'store design',
                'redesign',
                'figma'
            ],
            'Apps & integrations': [
                'app integration',
                'api',
                'webhook'
            ],
            'CRO': [
                'conversion',
                'cro',
                'optimization'
            ]
        },


        // ==========================================
        // WORDPRESS
        // ==========================================

        WordPress: {
            'Elementor': [
                'elementor'
            ],
            'WooCommerce': [
                'woocommerce'
            ],
            'Plugins & custom development': [
                'plugin',
                'php',
                'custom code'
            ],
            'Migration & performance': [
                'migration',
                'speed',
                'performance'
            ]
        },


        // ==========================================
        // SQUARESPACE
        // ==========================================

        Squarespace: {
            'Design': [
                'design',
                'redesign'
            ],
            'E-commerce': [
                'commerce',
                'store'
            ],
            'Custom code': [
                'custom code',
                'css',
                'javascript'
            ]
        },


        // ==========================================
        // ZAPIER
        // ==========================================

        Zapier: {
            'CRM integration': [
                'crm',
                'hubspot'
            ],
            'Workflow automation': [
                'workflow',
                'automation',
                'zap'
            ],
            'API & webhooks': [
                'api',
                'webhook'
            ]
        },


        // ==========================================
        // AI AGENTS
        // ==========================================

        'AI Agents': {
            'RAG & knowledge bases': [
                'rag',
                'knowledge base',
                'vector'
            ],
            'Voice agents': [
                'voice',
                'retell',
                'vapi'
            ],
            'Chatbots': [
                'chatbot',
                'assistant'
            ],
            'Tool integration': [
                'mcp',
                'tool calling',
                'api'
            ],
            'Business automation': [
                'automation',
                'workflow'
            ]
        },


        // ==========================================
        // MCP
        // ==========================================

        MCP: {
            'Server development': [
                'mcp server',
                'model context protocol'
            ],
            'Tool integration': [
                'tool',
                'integration',
                'api'
            ],
            'AI agents': [
                'agent',
                'llm'
            ]
        },


        // ==========================================
        // LOVABLE
        // ==========================================

        Lovable: {
            'MVP development': [
                'mvp',
                'prototype'
            ],
            'Supabase': [
                'supabase',
                'database'
            ],
            'Bug fixing': [
                'bug',
                'fix',
                'debug'
            ],
            'Deployment': [
                'deploy',
                'vercel'
            ]
        },


        // ==========================================
        // FRAMER
        // ==========================================

        Framer: {
            'Design & Figma': [
                'design',
                'figma'
            ],
            'CMS': [
                'cms'
            ],
            'Animation': [
                'animation',
                'interaction'
            ],
            'Custom components': [
                'component',
                'code'
            ]
        },


        // ==========================================
        // BUBBLE
        // ==========================================

        Bubble: {
            'SaaS & MVP': [
                'saas',
                'mvp'
            ],
            'Database & workflows': [
                'database',
                'workflow'
            ],
            'API integration': [
                'api',
                'integration'
            ]
        },


        // ==========================================
        // REACT
        // ==========================================

        React: {
            'Frontend development': [
                'frontend',
                'front-end',
                'react.js',
                'reactjs',
                'ui development',
                'component development'
            ],
            'Next.js development': [
                'next.js',
                'nextjs',
                'app router',
                'server components',
                'ssr',
                'static generation'
            ],
            'TypeScript & JavaScript': [
                'typescript',
                'javascript',
                'es6'
            ],
            'State management': [
                'redux',
                'zustand',
                'context api',
                'react query',
                'tanstack query',
                'state management'
            ],
            'UI design & styling': [
                'tailwind',
                'css',
                'material ui',
                'shadcn',
                'responsive',
                'figma',
                'bootstrap'
            ],
            'API & backend integration': [
                'api',
                'rest api',
                'graphql',
                'websocket',
                'backend',
                'node.js',
                'express'
            ],
            'Full-stack development': [
                'full stack',
                'full-stack',
                'fullstack',
                'mern',
                'mongodb',
                'postgresql',
                'supabase',
                'firebase'
            ],
            'Authentication & security': [
                'authentication',
                'authorization',
                'oauth',
                'jwt',
                'nextauth',
                'clerk',
                'security'
            ],
            'SaaS & dashboard development': [
                'saas',
                'dashboard',
                'admin panel',
                'web application',
                'mvp',
                'crm'
            ],
            'E-commerce & payments': [
                'e-commerce',
                'ecommerce',
                'stripe',
                'paypal',
                'checkout',
                'payment integration'
            ],
            'Bug fixing & optimization': [
                'bug',
                'debugging',
                'performance',
                'optimization',
                'refactoring',
                'code review'
            ],
            'AI & automation integration': [
                'openai',
                'chatgpt',
                'ai agent',
                'llm',
                'automation',
                'mcp',
                'rag'
            ],
            'Testing & deployment': [
                'jest',
                'vitest',
                'playwright',
                'cypress',
                'vercel',
                'docker',
                'ci/cd',
                'deployment'
            ]
        }
    };
const headers = { "Cache-Control": "no-store" };
function reply(body: unknown, status = 200) { return NextResponse.json(body, { status, headers }); }
function clean(value: unknown): string { return typeof value === "string" ? value.trim().replace(/\s+/g, " ") : ""; }
function failure(error: unknown) {
    console.error("Skills API:", error);
    const duplicate = typeof error === "object" && error !== null && "code" in error && error.code === 11000;
    return reply({ success: false, error: duplicate ? "Skill already exists." : "Unable to process skills request." }, duplicate ? 409 : 500);
}
async function bodyOf(request: NextRequest): Promise<Record<string, unknown> | null> {
    try { const body: unknown = await request.json(); return body !== null && typeof body === "object" && !Array.isArray(body) ? body as Record<string, unknown> : null; } catch { return null; }
}
function validId(value: unknown): value is string { return typeof value === "string" && /^[a-fA-F0-9]{24}$/.test(value); }
function nameError(name: string) {
    if (!name) return "Skill name is required.";
    if (name.length > 120) return "Use a skill name of 120 characters or fewer.";
    if (name.includes(",")) return "Enter one skill per request.";
    return null;
}
function strings(value: unknown): string[] { return Array.isArray(value) ? [...new Set(value.map(clean).filter(Boolean))] : []; }
function taxonomyKey(value: string) {
    const key = value.toLowerCase().replace(/\s+/g, "");
    return key === "ghl" ? "gohighlevel" : key;
}
function categoriesFor(name: string, value: unknown) {
    if (Array.isArray(value)) return value.flatMap(item => {
        if (!item || typeof item !== "object") return [];
        const category = clean(item.name), keywords = strings(item.keywords);
        return category && keywords.length ? [{ name: category, keywords }] : [];
    });
    const key = Object.keys(DEFAULT_CATEGORIES).find(k => taxonomyKey(k) === taxonomyKey(name));
    return Object.entries(key ? DEFAULT_CATEGORIES[key] : {}).map(([name, keywords]) => ({ name, keywords }));
}
// Default GET: scheduler. manage=true: management. watchlist=true: active skills only.
export async function GET(request: NextRequest) {
    try {
        await connectDB();
        const manage = request.nextUrl.searchParams.get("manage") === "true";
        const watchlist = request.nextUrl.searchParams.get("watchlist") === "true";
        const filter = manage ? {} : watchlist ? { active: true } : { notificationOn: true };
        const documents = await Skill.collection.find(filter, { projection: { name: 1, normalizedName: 1, active: 1, notificationOn: 1, aliases: 1, categories: 1, createdAt: 1, updatedAt: 1 } }).sort({ name: 1 }).toArray();
        if (manage || watchlist) {
            const skills = documents.map(doc => {
                const name = clean(doc.name), normalizedName = clean(doc.normalizedName) || name.toLowerCase();
                // Preserve legacy categories until an explicit categories array exists in MongoDB.
                return { _id: doc._id.toString(), name, normalizedName, active: doc.active === true, notificationOn: doc.notificationOn === true,
                    aliases: Array.isArray(doc.aliases) ? strings(doc.aliases) : taxonomyKey(name) === "gohighlevel" ? ["ghl", "go high level"] : [],
                    categories: categoriesFor(name, doc.categories) };
            }).filter(doc => doc.name);
            return reply({ success: true, skills, total: skills.length });
        }
        const skills = [...new Set(documents.map(doc => clean(doc.normalizedName) || clean(doc.name).toLowerCase()).filter(Boolean))];
        return reply({ success: true, skills, total: skills.length });
    } catch (error) { return failure(error); }
}
export async function POST(request: NextRequest) {
    try {
        const body = await bodyOf(request);
        if (!body) return reply({ success: false, error: "Invalid JSON body." }, 400);
        const name = clean(body.name), error = nameError(name);
        if (error) return reply({ success: false, error }, 400);
        if (typeof body.notificationOn !== "boolean") return reply({ success: false, error: "notificationOn must be Boolean." }, 400);
        await connectDB();
        const normalizedName = name.toLowerCase();
        const existing = await Skill.collection.findOne({ normalizedName });
        if (existing?.active === true) return reply({ success: false, error: "Skill already exists." }, 409);
        const now = new Date();
        if (existing) {
            await Skill.collection.updateOne({ _id: existing._id }, { $set: { name, active: true, notificationOn: body.notificationOn, updatedAt: now } });
            return reply({ success: true, restored: true, id: existing._id.toString() });
        }
        const result = await Skill.collection.insertOne({ name, normalizedName, active: true, notificationOn: body.notificationOn, createdAt: now, updatedAt: now });
        return reply({ success: true, id: result.insertedId.toString() }, 201);
    } catch (error) { return failure(error); }
}
export async function PUT(request: NextRequest) {
    try {
        const body = await bodyOf(request);
        if (!body || !validId(body.id)) return reply({ success: false, error: "Valid skill ID is required." }, 400);
        const name = clean(body.name), error = nameError(name);
        if (error) return reply({ success: false, error }, 400);
        if (typeof body.active !== "boolean" || typeof body.notificationOn !== "boolean") return reply({ success: false, error: "active and notificationOn must be Boolean." }, 400);
        await connectDB();
        const id = new Types.ObjectId(body.id);
        const current = await Skill.collection.findOne({ _id: id });
        if (!current) return reply({ success: false, error: "Skill not found." }, 404);
        const normalizedName = name === clean(current.name) ? clean(current.normalizedName) || name.toLowerCase() : name.toLowerCase();
        const duplicate = await Skill.collection.findOne({ normalizedName, _id: { $ne: id } });
        if (duplicate) return reply({ success: false, error: "Skill already exists." }, 409);
        const result = await Skill.collection.updateOne({ _id: id }, { $set: { name, normalizedName, active: body.active, notificationOn: body.active && body.notificationOn, updatedAt: new Date() } });
        if (!result.matchedCount) return reply({ success: false, error: "Skill not found." }, 404);
        return reply({ success: true });
    } catch (error) { return failure(error); }
}
export async function PATCH(request: NextRequest) {
    try {
        const body = await bodyOf(request);
        if (!body || !validId(body.id) || typeof body.notificationOn !== "boolean") return reply({ success: false, error: "Valid ID and Boolean notificationOn are required." }, 400);
        await connectDB();
        const result = await Skill.collection.updateOne({ _id: new Types.ObjectId(body.id), active: true }, { $set: { notificationOn: body.notificationOn, updatedAt: new Date() } });
        if (!result.matchedCount) return reply({ success: false, error: "Active skill not found." }, 404);
        return reply({ success: true });
    } catch (error) { return failure(error); }
}
export async function DELETE(request: NextRequest) {
    try {
        const body = await bodyOf(request);
        if (!body || !validId(body.id)) return reply({ success: false, error: "Valid skill ID is required." }, 400);
        await connectDB();
        const result = await Skill.collection.updateOne({ _id: new Types.ObjectId(body.id) }, { $set: { active: false, notificationOn: false, updatedAt: new Date() } });
        if (!result.matchedCount) return reply({ success: false, error: "Skill not found." }, 404);
        return reply({ success: true, deleted: true });
    } catch (error) { return failure(error); }
}
