
"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "./AuthProvider";
import JobAutoScheduler from "./JobAutoScheduler";

type PermissionPage = {
    _id: string;
    name: string;
    path: string;
    group?: string;
};

// ==========================================
// WATCHLIST CONFIGURATION
// ==========================================

const WATCHLIST_PAGES = [
    {
        name: "Upwork Watchlist",
        path: "/tech-watchlist"
    },
    {
        name: "Freelancer Watchlist",
        path: "/tech-watchlist/freelancer-watchlist"
    }
];

const normalizePath = (path: string) =>
    path.trim().replace(/\/+$/, "") || "/";

const normalizeGroup = (group?: string) =>
    (group || "").trim().toLowerCase();

// ==========================================
// MAIN NAVBAR COMPONENT
// ==========================================

export default function Navbar() {

    const { user, loading, setUser } = useAuth();

    const [pages, setPages] =
        useState<PermissionPage[]>([]);

    const [activeMenu, setActiveMenu] =
        useState<string | null>(null);

    const userId = user?._id;

    // ==========================================
    // FETCH USER PERMISSIONS
    // ==========================================

    useEffect(() => {

        const controller = new AbortController();

        setPages([]);
        setActiveMenu(null);

        if (!userId) return;

        async function getPermissions() {

            try {

                const response = await fetch(
                    "/api/my-permissions",
                    {
                        method: "POST",

                        headers: {
                            "Content-Type": "application/json"
                        },

                        body: JSON.stringify({ userId }),

                        credentials: "same-origin",

                        cache: "no-store",

                        signal: controller.signal
                    }
                );

                if (!response.ok) {
                    throw new Error(
                        `Unable to load permissions (${response.status}).`
                    );
                }

                const data = await response.json();

                if (!controller.signal.aborted) {

                    setPages(
                        Array.isArray(data.pages)
                            ? data.pages
                            : []
                    );

                }

            } catch (error) {

                if (!controller.signal.aborted) {

                    console.error(
                        "Permission Error:",
                        error
                    );

                }
            }
        }

        void getPermissions();

        return () => controller.abort();

    }, [userId]);

    // ==========================================
    // LOGOUT
    // ==========================================

    const logout = () => {

        localStorage.removeItem("user");

        document.cookie =
            "token=; path=/; max-age=0";

        setPages([]);

        setActiveMenu(null);

        setUser(null);

        window.location.href = "/login";
    };

    if (loading) return null;

    // ==========================================
    // WATCHLIST PERMISSIONS
    // ==========================================

    const allowedWatchlistPages =
        WATCHLIST_PAGES.filter(item =>

            !!user &&

            pages.some(page =>
                normalizePath(page.path) ===
                normalizePath(item.path)
            )

        );

    // ==========================================
    // GROUP REGULAR NAVIGATION PAGES
    // ==========================================

    const groupedPages = pages.reduce<
        Record<string, PermissionPage[]>
    >((groups, page) => {

        if (!user || !page?.group || !page.path) {
            return groups;
        }

        const group = normalizeGroup(page.group);

        const path = normalizePath(page.path);

        // Exclude Main group

        if (group === "main") {
            return groups;
        }

        // Exclude Watchlist group

        if (group === "tech watchlist") {
            return groups;
        }

        // Prevent duplicate Watchlist links

        if (
            path === "/tech-watchlist" ||
            path === "/freelancer-watchlist" ||
            path === "/tech-watchlist/freelancer-watchlist"
        ) {
            return groups;
        }

        const groupName = page.group.trim();

        if (!groups[groupName]) {
            groups[groupName] = [];
        }

        // Prevent duplicate pages

        if (
            !groups[groupName].some(
                item =>
                    normalizePath(item.path) === path
            )
        ) {

            groups[groupName].push(page);

        }

        return groups;

    }, {});

    // ==========================================
    // COMMON DROPDOWN COMPONENT
    // ==========================================

    const renderDropdown = (
        group: string,
        items: { name: string; path: string }[]
    ) => {

        const isOpen = activeMenu === group;

        return (

            <div
                key={group}

                className="relative flex items-center"

                onMouseEnter={() =>
                    setActiveMenu(group)
                }

                onMouseLeave={() =>
                    setActiveMenu(current =>
                        current === group ? null : current
                    )
                }

                onBlur={event => {

                    if (
                        !event.currentTarget.contains(
                            event.relatedTarget
                        )
                    ) {

                        setActiveMenu(current =>
                            current === group
                                ? null
                                : current
                        );

                    }

                }}

                onKeyDown={event => {

                    if (event.key === "Escape") {

                        setActiveMenu(null);

                        event.currentTarget
                            .querySelector("button")
                            ?.focus();

                    }

                }}
            >

                {/* DROPDOWN TRIGGER */}

                <button
                    type="button"

                    aria-expanded={isOpen}

                    onClick={() =>
                        setActiveMenu(group)
                    }

                    className="flex items-center gap-1 whitespace-nowrap text-sm font-semibold transition-colors hover:text-blue-400"
                >

                    <span>{group}</span>

                    <span className="relative top-[1px] text-[10px] leading-none">
                        ▼
                    </span>

                </button>

                {/* DROPDOWN CONTENT */}

                {isOpen && (

                    <div className="absolute left-0 top-full z-50 pt-3">

                        <div className="w-56 overflow-hidden rounded-xl bg-[#111B48] py-2 shadow-xl">

                            {items.map(page => (

                                <Link
                                    key={page.path}

                                    href={page.path}

                                    onClick={() =>
                                        setActiveMenu(null)
                                    }

                                    className="block whitespace-nowrap px-4 py-2.5 text-sm font-normal text-white transition-colors hover:bg-blue-600 focus:bg-blue-600"
                                >

                                    {page.name}

                                </Link>

                            ))}

                        </div>

                    </div>

                )}

            </div>

        );
    };

    // ==========================================
    // REGULAR NAVIGATION MENUS
    // ==========================================

    const renderMenu = () =>

        Object.entries(groupedPages)

            .sort(([a], [b]) => a.localeCompare(b))

            .map(([group, items]) =>

                items.length > 1 ? (

                    renderDropdown(group, items)

                ) : (

                    <Link
                        key={group}

                        href={items[0].path}

                        onMouseEnter={() =>
                            setActiveMenu(null)
                        }

                        onFocus={() =>
                            setActiveMenu(null)
                        }

                        className="whitespace-nowrap text-sm font-semibold transition-colors hover:text-blue-400"
                    >

                        {items[0].name}

                    </Link>

                )

            );

    // ==========================================
    // TECH WATCHLIST MENU
    // ==========================================

    const renderWatchlistMenu = () => {

        if (!allowedWatchlistPages.length) {
            return null;
        }

        return renderDropdown(
            "Tech Watchlist",
            allowedWatchlistPages
        );

    };

    // ==========================================
    // NAVBAR JSX
    // ==========================================

    return (

        <header className="absolute top-0 z-50 w-full">

            <nav className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-3 px-5 py-5">

                {/* LOGO AND MAIN MENU */}

                <div className="flex flex-wrap items-center gap-5 xl:gap-10">

                    <Link
                        href="/"

                        onMouseEnter={() =>
                            setActiveMenu(null)
                        }

                        className="shrink-0 text-2xl font-bold text-white"
                    >

                        Phoenix

                        <span className="text-blue-400">
                            .
                        </span>

                    </Link>

                    <div className="hidden flex-wrap items-center gap-5 text-white md:flex xl:gap-7">

                        {/* HOME */}

                        <Link
                            href="/"

                            onMouseEnter={() =>
                                setActiveMenu(null)
                            }

                            onFocus={() =>
                                setActiveMenu(null)
                            }

                            className="text-sm font-semibold transition-colors hover:text-blue-400"
                        >

                            Home

                        </Link>

                        {/* DYNAMIC MENUS */}

                        {renderMenu()}

                        {/* TECH WATCHLIST */}

                        {renderWatchlistMenu()}

                    </div>

                </div>

                {/* USER NAVIGATION */}

                <div
                    className="ml-auto flex shrink-0 items-center gap-3 text-white md:gap-5"

                    onMouseEnter={() =>
                        setActiveMenu(null)
                    }
                >

                    {user ? (

                        <>

                            <Link
                                href="/profile"

                                className="hidden whitespace-nowrap text-sm font-semibold md:block"
                            >

                                Hi {user.name}

                            </Link>

                            <button
                                type="button"

                                onClick={logout}

                                className="whitespace-nowrap text-sm font-semibold transition-colors hover:text-red-400"
                            >

                                Logout

                            </button>

                            <div className="relative flex shrink-0 items-center border-l border-white/25 pl-3 md:pl-5">

                                <JobAutoScheduler
                                    key={user._id}
                                    userId={user._id}
                                />

                            </div>

                        </>

                    ) : (

                        <>

                            <Link
                                href="/login"

                                className="text-sm font-semibold"
                            >

                                Login

                            </Link>

                            <Link
                                href="/signup"

                                className="text-sm font-semibold"
                            >

                                Signup

                            </Link>

                        </>

                    )}

                </div>

            </nav>

        </header>

    );
}
