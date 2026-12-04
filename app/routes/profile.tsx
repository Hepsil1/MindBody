import { useNavigate } from "react-router";
import { useState, useEffect, useRef } from "react";
import { AuthUtils, type User, type Address, type UserSettings } from "../utils/auth";
import { StorageUtils } from "../utils/storage";
import { useModalA11y } from "../components/admin/useModalA11y";
import { useI18n, useMoney, LLink } from "../i18n";
import { formatHeight } from "../utils/height";

export function meta() {
    return [
        { title: "Особистий кабінет | MIND BODY" },
        // User-specific account page — must never be indexed.
        { name: "robots", content: "noindex, nofollow" },
    ];
}

type DashboardTab = "overview" | "orders" | "addresses" | "settings";

interface Order {
    id: string;
    date: string;
    status: "pending" | "processing" | "shipped" | "delivered" | "cancelled";
    total: number;
    items: Array<{
        name: string;
        image: string;
        quantity: number;
        price: number;
        size?: string;
        height?: string | null;
        color?: string;
    }>;
}

export default function Profile() {
    const navigate = useNavigate();
    const { t, lp, locale } = useI18n();
    const money = useMoney();
    const [user, setUser] = useState<User | null>(null);
    const [activeTab, setActiveTab] = useState<DashboardTab>("overview");
    const [orders, setOrders] = useState<Order[]>([]);
    const [addresses, setAddresses] = useState<Address[]>([]);
    const [settings, setSettings] = useState<UserSettings | null>(null);
    const [wishlistCount, setWishlistCount] = useState(0);

    // Edit profile state
    const [isEditing, setIsEditing] = useState(false);
    const [editName, setEditName] = useState("");
    const [editPhone, setEditPhone] = useState("");
    // Profile-completion modal — pops up after a FIRST Google sign-in (a Google
    // account with no phone yet) to capture name + phone for COD delivery.
    const [showCompleteModal, setShowCompleteModal] = useState(false);
    const [completeSaving, setCompleteSaving] = useState(false);

    // Change password state
    const [showPasswordModal, setShowPasswordModal] = useState(false);
    const [currentPassword, setCurrentPassword] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [confirmNewPassword, setConfirmNewPassword] = useState("");
    const [passwordError, setPasswordError] = useState("");
    const [passwordSuccess, setPasswordSuccess] = useState("");

    // Add address state
    const [showAddressModal, setShowAddressModal] = useState(false);
    const [newAddress, setNewAddress] = useState({
        label: "",
        city: "",
        warehouse: "",
        isDefault: false,
    });

    // Toast state
    const [toast, setToast] = useState<{ message: string; type: "success" | "error" } | null>(null);

    // Accessible modals (shared hook): Escape closes, Tab trapped inside, focus
    // moves in on open and returns to the trigger on close.
    const passwordModalRef = useRef<HTMLDivElement>(null);
    const addressModalRef = useRef<HTMLDivElement>(null);
    const completeModalRef = useRef<HTMLDivElement>(null);
    useModalA11y(passwordModalRef, () => setShowPasswordModal(false), showPasswordModal);
    useModalA11y(addressModalRef, () => setShowAddressModal(false), showAddressModal);
    useModalA11y(completeModalRef, () => setShowCompleteModal(false), showCompleteModal);

    useEffect(() => {
        const initProfile = async () => {
            const authState = await AuthUtils.getAuthStateAsync();
            if (!authState.isAuthenticated || !authState.user) {
                // Atom C: preserve intent so /auth returns user to
                // /profile after login.  /auth reads ?redirect param.
                navigate(lp("/auth?redirect=/profile"));
                return;
            }
            setUser(authState.user);
            setEditName(authState.user.name);
            setEditPhone(authState.user.phone || "");
            // First Google sign-in (a Google account that has no phone yet):
            // pop the completion modal to capture name + phone. Scoped to Google —
            // the email sign-up form already collects a phone of its own.
            if (authState.user.provider === "google" && !authState.user.phone) {
                setShowCompleteModal(true);
            }

            // Load data
            setAddresses(AuthUtils.getAddresses());
            setSettings(AuthUtils.getSettings());
            setWishlistCount(StorageUtils.getWishlist().length);

            // Load orders. The server reads identity from the HttpOnly session
            // cookie (sent automatically on this same-origin request) and returns
            // 401 { error } when there's no session — guard against non-array
            // bodies so a non-OK response can't land in `orders` and break
            // the later orders.slice()/orders.map().
            if (authState.user) {
                fetch("/api/orders/list")
                    .then((res) => (res.ok ? res.json() : []))
                    .then((data) => setOrders(Array.isArray(data) ? data : []))
                    .catch((err) => console.error("Failed to fetch orders:", err));
            }
        };

        initProfile();

        // Subscribe to changes
        const unsubAuth = AuthUtils.subscribeToAuth(() => {
            const state = AuthUtils.getAuthState();
            if (!state.isAuthenticated) {
                // Atom C: preserve intent so /auth returns user to
                // /profile after login.  /auth reads ?redirect param.
                navigate(lp("/auth?redirect=/profile"));
            } else {
                setUser(state.user);
            }
        });

        const unsubWishlist = StorageUtils.subscribeToWishlist(() => {
            setWishlistCount(StorageUtils.getWishlist().length);
        });

        return () => {
            unsubAuth();
            unsubWishlist();
        };
        // `lp` is a per-render closure over `locale` — depending on `locale`
        // keeps the effect stable while staying correct on locale switch.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [navigate, locale]);

    const showToast = (message: string, type: "success" | "error") => {
        setToast({ message, type });
        setTimeout(() => setToast(null), 3000);
    };

    const handleLogout = async () => {
        await AuthUtils.logout();
        navigate(lp("/"));
    };

    const handleSaveProfile = async () => {
        const trimmedName = editName.trim();
        if (trimmedName.length < 2) {
            showToast("Вкажіть ім'я", "error");
            return;
        }
        // Phone is required for a COD store — validate before saving.
        if (editPhone.replace(/\D/g, "").length < 10) {
            showToast("Вкажіть коректний номер телефону", "error");
            return;
        }
        const result = await AuthUtils.updateProfile({
            name: trimmedName,
            phone: editPhone.trim(),
        });
        if (result.success && result.user) {
            setUser(result.user);
            setIsEditing(false);
            showToast("Профіль оновлено!", "success");
        } else {
            showToast(result.message || "Не вдалося зберегти", "error");
        }
    };

    // Save handler for the first-Google-login completion modal (name + phone).
    const handleCompleteProfile = async () => {
        const trimmedName = editName.trim();
        if (trimmedName.length < 2) {
            showToast("Вкажіть ім'я", "error");
            return;
        }
        if (editPhone.replace(/\D/g, "").length < 10) {
            showToast("Вкажіть коректний номер телефону", "error");
            return;
        }
        setCompleteSaving(true);
        const result = await AuthUtils.updateProfile({
            name: trimmedName,
            phone: editPhone.trim(),
        });
        setCompleteSaving(false);
        if (result.success && result.user) {
            setUser(result.user);
            setShowCompleteModal(false);
            showToast("Дякуємо! Профіль збережено.", "success");
        } else {
            showToast(result.message || "Не вдалося зберегти", "error");
        }
    };

    const handleChangePassword = async () => {
        setPasswordError("");
        setPasswordSuccess("");

        if (newPassword !== confirmNewPassword) {
            setPasswordError("Паролі не співпадають");
            return;
        }

        const result = await AuthUtils.changePassword(currentPassword, newPassword);
        if (result.success) {
            setPasswordSuccess(result.message);
            setTimeout(() => {
                setShowPasswordModal(false);
                setCurrentPassword("");
                setNewPassword("");
                setConfirmNewPassword("");
                showToast("Пароль змінено!", "success");
            }, 1500);
        } else {
            setPasswordError(result.message);
        }
    };

    const handleAddAddress = () => {
        if (!newAddress.label || !newAddress.city || !newAddress.warehouse) {
            showToast("Заповніть всі поля", "error");
            return;
        }
        AuthUtils.saveAddress(newAddress);
        setAddresses(AuthUtils.getAddresses());
        setShowAddressModal(false);
        setNewAddress({ label: "", city: "", warehouse: "", isDefault: false });
        showToast("Адресу додано!", "success");
    };

    const handleDeleteAddress = (id: string) => {
        AuthUtils.deleteAddress(id);
        setAddresses(AuthUtils.getAddresses());
        showToast("Адресу видалено", "success");
    };

    const handleSettingsChange = <K extends keyof UserSettings>(key: K, value: UserSettings[K]) => {
        if (!settings) return;
        const newSettings = { ...settings, [key]: value };
        setSettings(newSettings);
        AuthUtils.saveSettings(newSettings);
        showToast("Налаштування збережено", "success");
    };

    const getStatusLabel = (status: Order["status"]) => {
        const labels = {
            pending: { text: "Очікує", color: "#f59e0b" },
            processing: { text: "Обробляється", color: "#3b82f6" },
            shipped: { text: "Відправлено", color: "#8b5cf6" },
            delivered: { text: "Доставлено", color: "#10b981" },
            cancelled: { text: "Скасовано", color: "#ef4444" },
        };
        return labels[status];
    };

    const getInitials = (name: string) => {
        return (
            (name || "")
                .trim()
                .split(/\s+/)
                .filter(Boolean)
                .map((n) => n[0])
                .join("")
                .toUpperCase()
                .slice(0, 2) || "?"
        );
    };

    if (!user) {
        return (
            <main className="dashboard-page">
                <div className="dashboard-loading">
                    <div className="spinner"></div>
                    <p>{t("Завантаження...")}</p>
                </div>
            </main>
        );
    }

    return (
        <main className="dashboard-page">
            {/* Hero Section */}
            <section className="dashboard-hero">
                <div className="container">
                    <div className="dashboard-hero__content">
                        <div className="dashboard-hero__avatar">
                            {user.avatar ? (
                                <img src={user.avatar} alt={user.name} />
                            ) : (
                                <span>{getInitials(user.name)}</span>
                            )}
                        </div>
                        <div className="dashboard-hero__info">
                            <h1>
                                {t("Привіт,")} <em>{user.name.split(" ")[0]}</em>!
                            </h1>
                            <p>{user.email}</p>
                        </div>
                        <button className="dashboard-hero__logout" onClick={handleLogout}>
                            <svg
                                width="20"
                                height="20"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                            >
                                <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
                                <polyline points="16 17 21 12 16 7" />
                                <line x1="21" y1="12" x2="9" y2="12" />
                            </svg>
                            {t("Вийти")}
                        </button>
                    </div>
                </div>
            </section>

            {/* Dashboard Content */}
            <section className="dashboard-content">
                <div className="container">
                    {/* Quick Stats */}
                    <div className="dashboard-stats">
                        <div className="stat-card">
                            <div className="stat-card__icon">
                                <svg
                                    width="24"
                                    height="24"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                >
                                    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                                    <line x1="3" y1="6" x2="21" y2="6" />
                                    <path d="M16 10a4 4 0 0 1-8 0" />
                                </svg>
                            </div>
                            <div className="stat-card__content">
                                <span className="stat-card__value">{orders.length}</span>
                                <span className="stat-card__label">{t("Замовлень")}</span>
                            </div>
                        </div>
                        <div className="stat-card">
                            <div className="stat-card__icon">
                                <svg
                                    width="24"
                                    height="24"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                >
                                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                                </svg>
                            </div>
                            <div className="stat-card__content">
                                <span className="stat-card__value">{wishlistCount}</span>
                                <span className="stat-card__label">{t("В обраному")}</span>
                            </div>
                        </div>
                    </div>

                    {/* Navigation Tabs */}
                    <div className="dashboard-tabs">
                        <button
                            className={`dashboard-tab ${activeTab === "overview" ? "active" : ""}`}
                            onClick={() => setActiveTab("overview")}
                        >
                            <svg
                                width="18"
                                height="18"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                            >
                                <rect x="3" y="3" width="7" height="7" />
                                <rect x="14" y="3" width="7" height="7" />
                                <rect x="14" y="14" width="7" height="7" />
                                <rect x="3" y="14" width="7" height="7" />
                            </svg>
                            {t("Огляд")}
                        </button>
                        <button
                            className={`dashboard-tab ${activeTab === "orders" ? "active" : ""}`}
                            onClick={() => setActiveTab("orders")}
                        >
                            <svg
                                width="18"
                                height="18"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                            >
                                <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                                <line x1="3" y1="6" x2="21" y2="6" />
                                <path d="M16 10a4 4 0 0 1-8 0" />
                            </svg>
                            {t("Замовлення@@tab")}
                        </button>
                        <button
                            className={`dashboard-tab ${activeTab === "addresses" ? "active" : ""}`}
                            onClick={() => setActiveTab("addresses")}
                        >
                            <svg
                                width="18"
                                height="18"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                            >
                                <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                                <circle cx="12" cy="10" r="3" />
                            </svg>
                            {t("Адреси")}
                        </button>
                        <button
                            className={`dashboard-tab ${activeTab === "settings" ? "active" : ""}`}
                            onClick={() => setActiveTab("settings")}
                        >
                            <svg
                                width="18"
                                height="18"
                                viewBox="0 0 24 24"
                                fill="none"
                                stroke="currentColor"
                                strokeWidth="2"
                            >
                                <circle cx="12" cy="12" r="3" />
                                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                            </svg>
                            {t("Налаштування")}
                        </button>
                    </div>

                    {/* Tab Content */}
                    <div className="dashboard-panel">
                        {/* Overview Tab */}
                        {activeTab === "overview" && (
                            <div className="dashboard-overview">
                                {/* Quick Actions */}
                                <div className="quick-actions">
                                    <h3 className="section-title">{t("Швидкі дії")}</h3>
                                    <div className="quick-actions__grid">
                                        <LLink to="/shop/yoga" className="action-card">
                                            <div className="action-card__icon">
                                                <svg
                                                    width="22"
                                                    height="22"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <circle cx="9" cy="21" r="1" />
                                                    <circle cx="20" cy="21" r="1" />
                                                    <path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
                                                </svg>
                                            </div>
                                            <span>{t("Каталог")}</span>
                                        </LLink>
                                        <LLink to="/wishlist" className="action-card">
                                            <div className="action-card__icon">
                                                <svg
                                                    width="22"
                                                    height="22"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
                                                </svg>
                                            </div>
                                            <span>{t("Обране")}</span>
                                            {wishlistCount > 0 && (
                                                <span className="action-card__badge">
                                                    {wishlistCount}
                                                </span>
                                            )}
                                        </LLink>
                                        <LLink to="/contacts" className="action-card">
                                            <div className="action-card__icon">
                                                <svg
                                                    width="22"
                                                    height="22"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                                                </svg>
                                            </div>
                                            <span>{t("Підтримка")}</span>
                                        </LLink>
                                        <button
                                            className="action-card"
                                            onClick={() => setActiveTab("settings")}
                                        >
                                            <div className="action-card__icon">
                                                <svg
                                                    width="22"
                                                    height="22"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <circle cx="12" cy="12" r="3" />
                                                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                                                </svg>
                                            </div>
                                            <span>{t("Налаштування")}</span>
                                        </button>
                                    </div>
                                </div>

                                {/* Profile Card */}
                                <div className="profile-card">
                                    <div className="profile-card__header">
                                        <h3>
                                            <svg
                                                width="20"
                                                height="20"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                            >
                                                <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                                                <circle cx="12" cy="7" r="4" />
                                            </svg>
                                            {t("Інформація профілю")}
                                        </h3>
                                        {!isEditing ? (
                                            <button
                                                className="profile-card__edit"
                                                onClick={() => setIsEditing(true)}
                                            >
                                                <svg
                                                    width="14"
                                                    height="14"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="2"
                                                >
                                                    <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
                                                    <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z" />
                                                </svg>
                                                {t("Редагувати")}
                                            </button>
                                        ) : (
                                            <div className="profile-card__actions">
                                                <button
                                                    className="btn-cancel"
                                                    onClick={() => setIsEditing(false)}
                                                >
                                                    {t("Скасувати")}
                                                </button>
                                                <button
                                                    className="btn-save"
                                                    onClick={handleSaveProfile}
                                                >
                                                    {t("Зберегти")}
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                    <div className="profile-card__content">
                                        <div className="profile-grid">
                                            <div className="profile-field">
                                                <label>
                                                    <svg
                                                        width="12"
                                                        height="12"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
                                                        <circle cx="12" cy="7" r="4" />
                                                    </svg>
                                                    {t("Ім'я")}
                                                </label>
                                                {isEditing ? (
                                                    <input
                                                        type="text"
                                                        value={editName}
                                                        onChange={(e) =>
                                                            setEditName(e.target.value)
                                                        }
                                                    />
                                                ) : (
                                                    <span>{user.name}</span>
                                                )}
                                            </div>
                                            <div className="profile-field">
                                                <label>
                                                    <svg
                                                        width="12"
                                                        height="12"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                                                        <polyline points="22,6 12,13 2,6" />
                                                    </svg>
                                                    Email
                                                </label>
                                                <span>{user.email}</span>
                                            </div>
                                            <div className="profile-field">
                                                <label>
                                                    <svg
                                                        width="12"
                                                        height="12"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" />
                                                    </svg>
                                                    {t("Телефон")}
                                                </label>
                                                {isEditing ? (
                                                    <input
                                                        type="tel"
                                                        value={editPhone}
                                                        onChange={(e) =>
                                                            setEditPhone(e.target.value)
                                                        }
                                                        placeholder="+380 XX XXX XX XX"
                                                    />
                                                ) : (
                                                    <span>{user.phone || t("Не вказано")}</span>
                                                )}
                                            </div>
                                            <div className="profile-field">
                                                <label>
                                                    <svg
                                                        width="12"
                                                        height="12"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                                                        <polyline points="22 4 12 14.01 9 11.01" />
                                                    </svg>
                                                    {t("Метод реєстрації")}
                                                </label>
                                                <span className="profile-provider">
                                                    {user.provider === "google" ? (
                                                        <>
                                                            <svg
                                                                width="14"
                                                                height="14"
                                                                viewBox="0 0 24 24"
                                                            >
                                                                <path
                                                                    fill="#4285F4"
                                                                    d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                                                                />
                                                                <path
                                                                    fill="#34A853"
                                                                    d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                                                                />
                                                                <path
                                                                    fill="#FBBC05"
                                                                    d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                                                                />
                                                                <path
                                                                    fill="#EA4335"
                                                                    d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                                                                />
                                                            </svg>
                                                            Google
                                                        </>
                                                    ) : (
                                                        <>
                                                            <svg
                                                                width="14"
                                                                height="14"
                                                                viewBox="0 0 24 24"
                                                                fill="none"
                                                                stroke="currentColor"
                                                                strokeWidth="2"
                                                            >
                                                                <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                                                                <polyline points="22,6 12,13 2,6" />
                                                            </svg>
                                                            Email
                                                        </>
                                                    )}
                                                </span>
                                            </div>
                                        </div>
                                    </div>
                                    {user.provider === "email" && (
                                        <button
                                            className="profile-card__password"
                                            onClick={() => setShowPasswordModal(true)}
                                        >
                                            <svg
                                                width="14"
                                                height="14"
                                                viewBox="0 0 24 24"
                                                fill="none"
                                                stroke="currentColor"
                                                strokeWidth="2"
                                            >
                                                <rect
                                                    x="3"
                                                    y="11"
                                                    width="18"
                                                    height="11"
                                                    rx="2"
                                                    ry="2"
                                                />
                                                <path d="M7 11V7a5 5 0 0 1 10 0v4" />
                                            </svg>
                                            {t("Змінити пароль")}
                                        </button>
                                    )}
                                </div>

                                {/* Recent Orders */}
                                {orders.length > 0 && (
                                    <div className="recent-orders">
                                        <div className="recent-orders__header">
                                            <h3>{t("Останні замовлення")}</h3>
                                            <button onClick={() => setActiveTab("orders")}>
                                                {t("Всі замовлення →")}
                                            </button>
                                        </div>
                                        <div className="recent-orders__list">
                                            {orders.slice(0, 3).map((order) => (
                                                <div key={order.id} className="order-card">
                                                    <div className="order-card__header">
                                                        <span className="order-card__id">
                                                            #{order.id}
                                                        </span>
                                                        <span
                                                            className="order-card__status"
                                                            style={{
                                                                background: getStatusLabel(
                                                                    order.status,
                                                                ).color,
                                                            }}
                                                        >
                                                            {t(getStatusLabel(order.status).text)}
                                                        </span>
                                                    </div>
                                                    <div className="order-card__date">
                                                        {order.date}
                                                    </div>
                                                    <div className="order-card__total">
                                                        {money(order.total)}
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Orders Tab */}
                        {activeTab === "orders" && (
                            <div className="orders-section">
                                <h3>{t("Мої замовлення")}</h3>
                                {orders.length === 0 ? (
                                    <div className="empty-state">
                                        <div className="empty-state__visual">
                                            <div className="empty-state__circle">
                                                <svg
                                                    width="40"
                                                    height="40"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="1.5"
                                                >
                                                    <path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z" />
                                                    <line x1="3" y1="6" x2="21" y2="6" />
                                                    <path d="M16 10a4 4 0 0 1-8 0" />
                                                </svg>
                                            </div>
                                        </div>
                                        <h4>{t("У вас ще немає замовлень")}</h4>
                                        <p>
                                            {t(
                                                "Перейдіть до каталогу, щоб зробити перше замовлення",
                                            )}
                                        </p>
                                        <LLink to="/shop/yoga" className="btn-primary">
                                            {t("Перейти до каталогу")}
                                        </LLink>
                                    </div>
                                ) : (
                                    <div className="orders-list">
                                        {orders.map((order) => (
                                            <div key={order.id} className="order-item-full">
                                                <div className="order-item-full__header">
                                                    <div className="order-item-full__info">
                                                        <span className="order-item-full__id">
                                                            {t("Замовлення #{id}", {
                                                                id: order.id,
                                                            })}
                                                        </span>
                                                        <span className="order-item-full__date">
                                                            {order.date}
                                                        </span>
                                                    </div>
                                                    <span
                                                        className="order-item-full__status"
                                                        style={{
                                                            background: getStatusLabel(order.status)
                                                                .color,
                                                        }}
                                                    >
                                                        {t(getStatusLabel(order.status).text)}
                                                    </span>
                                                </div>
                                                <div className="order-item-full__products">
                                                    {order.items.map((item, idx) => (
                                                        <div key={idx} className="order-product">
                                                            <img src={item.image} alt={item.name} />
                                                            <div className="order-product__info">
                                                                <span>{item.name}</span>
                                                                <span className="order-product__meta">
                                                                    {item.size && (
                                                                        <span
                                                                            style={{
                                                                                marginRight: 8,
                                                                            }}
                                                                        >
                                                                            {t("Розмір: {size}", {
                                                                                size: item.size,
                                                                            })}
                                                                        </span>
                                                                    )}
                                                                    {item.height && (
                                                                        <span
                                                                            style={{
                                                                                marginRight: 8,
                                                                            }}
                                                                        >
                                                                            {t("Зріст: {height}", {
                                                                                height: formatHeight(
                                                                                    item.height,
                                                                                    t("см"),
                                                                                ),
                                                                            })}
                                                                        </span>
                                                                    )}
                                                                    {item.color && (
                                                                        <span
                                                                            style={{
                                                                                marginRight: 8,
                                                                            }}
                                                                        >
                                                                            {t("Колір: {color}", {
                                                                                color: item.color,
                                                                            })}
                                                                        </span>
                                                                    )}
                                                                    <span
                                                                        style={{ fontWeight: 600 }}
                                                                    >
                                                                        {t("{n} шт", {
                                                                            n: item.quantity,
                                                                        })}
                                                                    </span>
                                                                </span>
                                                            </div>
                                                            <span className="order-product__price">
                                                                {money(item.price)}
                                                            </span>
                                                        </div>
                                                    ))}
                                                </div>
                                                <div className="order-item-full__footer">
                                                    <span className="order-item-full__total">
                                                        {t("Разом: {total}", {
                                                            total: money(order.total),
                                                        })}
                                                    </span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Addresses Tab */}
                        {activeTab === "addresses" && (
                            <div className="addresses-section">
                                <div className="addresses-section__header">
                                    <h3>{t("Мої адреси")}</h3>
                                    <button
                                        className="btn-add"
                                        onClick={() => setShowAddressModal(true)}
                                    >
                                        <svg
                                            width="16"
                                            height="16"
                                            viewBox="0 0 24 24"
                                            fill="none"
                                            stroke="currentColor"
                                            strokeWidth="2"
                                        >
                                            <line x1="12" y1="5" x2="12" y2="19" />
                                            <line x1="5" y1="12" x2="19" y2="12" />
                                        </svg>
                                        {t("Додати адресу")}
                                    </button>
                                </div>
                                {addresses.length === 0 ? (
                                    <div className="empty-state">
                                        <div className="empty-state__visual">
                                            <div className="empty-state__circle">
                                                <svg
                                                    width="40"
                                                    height="40"
                                                    viewBox="0 0 24 24"
                                                    fill="none"
                                                    stroke="currentColor"
                                                    strokeWidth="1.5"
                                                >
                                                    <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z" />
                                                    <circle cx="12" cy="10" r="3" />
                                                </svg>
                                            </div>
                                        </div>
                                        <h4>{t("Немає збережених адрес")}</h4>
                                        <p>
                                            {t(
                                                "Додайте адресу доставки для швидкого оформлення замовлень",
                                            )}
                                        </p>
                                    </div>
                                ) : (
                                    <div className="addresses-grid">
                                        {addresses.map((addr) => (
                                            <div
                                                key={addr.id}
                                                className={`address-card ${addr.isDefault ? "default" : ""}`}
                                            >
                                                {addr.isDefault && (
                                                    <span className="address-card__badge">
                                                        {t("За замовчуванням")}
                                                    </span>
                                                )}
                                                <h4>{addr.label}</h4>
                                                <p>{addr.city}</p>
                                                <p>{addr.warehouse}</p>
                                                <button
                                                    className="address-card__delete"
                                                    onClick={() => handleDeleteAddress(addr.id)}
                                                >
                                                    <svg
                                                        width="16"
                                                        height="16"
                                                        viewBox="0 0 24 24"
                                                        fill="none"
                                                        stroke="currentColor"
                                                        strokeWidth="2"
                                                    >
                                                        <polyline points="3 6 5 6 21 6" />
                                                        <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                                    </svg>
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        )}

                        {/* Settings Tab */}
                        {activeTab === "settings" && settings && (
                            <div className="settings-section">
                                <h3>{t("Налаштування")}</h3>

                                <div className="settings-group">
                                    <h4>{t("Сповіщення")}</h4>
                                    <label className="setting-toggle">
                                        <span>{t("Email сповіщення")}</span>
                                        <input
                                            type="checkbox"
                                            checked={settings.notifications.email}
                                            onChange={(e) =>
                                                handleSettingsChange("notifications", {
                                                    ...settings.notifications,
                                                    email: e.target.checked,
                                                })
                                            }
                                        />
                                        <span className="toggle-slider"></span>
                                    </label>
                                    <label className="setting-toggle">
                                        <span>{t("SMS сповіщення")}</span>
                                        <input
                                            type="checkbox"
                                            checked={settings.notifications.sms}
                                            onChange={(e) =>
                                                handleSettingsChange("notifications", {
                                                    ...settings.notifications,
                                                    sms: e.target.checked,
                                                })
                                            }
                                        />
                                        <span className="toggle-slider"></span>
                                    </label>
                                    <label className="setting-toggle">
                                        <span>{t("Промо-акції та знижки")}</span>
                                        <input
                                            type="checkbox"
                                            checked={settings.notifications.promotions}
                                            onChange={(e) =>
                                                handleSettingsChange("notifications", {
                                                    ...settings.notifications,
                                                    promotions: e.target.checked,
                                                })
                                            }
                                        />
                                        <span className="toggle-slider"></span>
                                    </label>
                                </div>

                                <div className="settings-group">
                                    <h4>{t("Мова")}</h4>
                                    <div className="setting-select">
                                        <select
                                            value={settings.language}
                                            onChange={(e) =>
                                                handleSettingsChange(
                                                    "language",
                                                    e.target.value as UserSettings["language"],
                                                )
                                            }
                                        >
                                            <option value="uk">Українська</option>
                                            <option value="en">English</option>
                                        </select>
                                    </div>
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            </section>

            {/* Password Modal */}
            {showPasswordModal && (
                <div className="modal-overlay" onClick={() => setShowPasswordModal(false)}>
                    <div
                        className="modal"
                        onClick={(e) => e.stopPropagation()}
                        ref={passwordModalRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="password-modal-title"
                    >
                        <div className="modal__header">
                            <h3 id="password-modal-title">{t("Змінити пароль")}</h3>
                            <button
                                type="button"
                                className="modal__close"
                                aria-label={t("Закрити")}
                                onClick={() => setShowPasswordModal(false)}
                            >
                                <svg
                                    width="20"
                                    height="20"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                >
                                    <line x1="18" y1="6" x2="6" y2="18" />
                                    <line x1="6" y1="6" x2="18" y2="18" />
                                </svg>
                            </button>
                        </div>
                        <div className="modal__content">
                            {passwordError && (
                                <div className="modal__error">{t(passwordError)}</div>
                            )}
                            {passwordSuccess && (
                                <div className="modal__success">{t(passwordSuccess)}</div>
                            )}
                            <div className="form-group">
                                <label>{t("Поточний пароль")}</label>
                                <input
                                    type="password"
                                    value={currentPassword}
                                    onChange={(e) => setCurrentPassword(e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label>{t("Новий пароль")}</label>
                                <input
                                    type="password"
                                    value={newPassword}
                                    onChange={(e) => setNewPassword(e.target.value)}
                                />
                            </div>
                            <div className="form-group">
                                <label>{t("Підтвердіть новий пароль")}</label>
                                <input
                                    type="password"
                                    value={confirmNewPassword}
                                    onChange={(e) => setConfirmNewPassword(e.target.value)}
                                />
                            </div>
                        </div>
                        <div className="modal__footer">
                            <button
                                className="btn-cancel"
                                onClick={() => setShowPasswordModal(false)}
                            >
                                {t("Скасувати")}
                            </button>
                            <button className="btn-primary" onClick={handleChangePassword}>
                                {t("Змінити")}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Address Modal */}
            {showAddressModal && (
                <div className="modal-overlay" onClick={() => setShowAddressModal(false)}>
                    <div
                        className="modal"
                        onClick={(e) => e.stopPropagation()}
                        ref={addressModalRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="address-modal-title"
                    >
                        <div className="modal__header">
                            <h3 id="address-modal-title">{t("Додати адресу")}</h3>
                            <button
                                type="button"
                                className="modal__close"
                                aria-label={t("Закрити")}
                                onClick={() => setShowAddressModal(false)}
                            >
                                <svg
                                    width="20"
                                    height="20"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                >
                                    <line x1="18" y1="6" x2="6" y2="18" />
                                    <line x1="6" y1="6" x2="18" y2="18" />
                                </svg>
                            </button>
                        </div>
                        <div className="modal__content">
                            <div className="form-group">
                                <label>{t('Назва (наприклад, "Дім", "Робота")')}</label>
                                <input
                                    type="text"
                                    value={newAddress.label}
                                    onChange={(e) =>
                                        setNewAddress({ ...newAddress, label: e.target.value })
                                    }
                                    placeholder={t("Дім")}
                                />
                            </div>
                            <div className="form-group">
                                <label>{t("Місто")}</label>
                                <input
                                    type="text"
                                    value={newAddress.city}
                                    onChange={(e) =>
                                        setNewAddress({ ...newAddress, city: e.target.value })
                                    }
                                    placeholder={t("Київ")}
                                />
                            </div>
                            <div className="form-group">
                                <label>{t("Відділення / Адреса")}</label>
                                <input
                                    type="text"
                                    value={newAddress.warehouse}
                                    onChange={(e) =>
                                        setNewAddress({ ...newAddress, warehouse: e.target.value })
                                    }
                                    placeholder={t("Відділення Нова Пошта №1")}
                                />
                            </div>
                            <label className="auth-checkbox">
                                <input
                                    type="checkbox"
                                    checked={newAddress.isDefault}
                                    onChange={(e) =>
                                        setNewAddress({
                                            ...newAddress,
                                            isDefault: e.target.checked,
                                        })
                                    }
                                />
                                <span className="checkmark"></span>
                                <span>{t("Зробити адресою за замовчуванням")}</span>
                            </label>
                        </div>
                        <div className="modal__footer">
                            <button
                                className="btn-cancel"
                                onClick={() => setShowAddressModal(false)}
                            >
                                {t("Скасувати")}
                            </button>
                            <button className="btn-primary" onClick={handleAddAddress}>
                                {t("Додати")}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Profile-completion modal — first Google sign-in (name + phone) */}
            {showCompleteModal && (
                <div className="modal-overlay" onClick={() => setShowCompleteModal(false)}>
                    <div
                        className="modal"
                        onClick={(e) => e.stopPropagation()}
                        ref={completeModalRef}
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="complete-modal-title"
                    >
                        <div className="modal__header">
                            <h3 id="complete-modal-title">{t("Вітаємо в MIND BODY!")}</h3>
                            <button
                                type="button"
                                className="modal__close"
                                aria-label={t("Закрити")}
                                onClick={() => setShowCompleteModal(false)}
                            >
                                <svg
                                    width="20"
                                    height="20"
                                    viewBox="0 0 24 24"
                                    fill="none"
                                    stroke="currentColor"
                                    strokeWidth="2"
                                >
                                    <line x1="18" y1="6" x2="6" y2="18" />
                                    <line x1="6" y1="6" x2="18" y2="18" />
                                </svg>
                            </button>
                        </div>
                        <div className="modal__content">
                            <p className="modal__lead">
                                {t(
                                    "Залиште ім'я та номер телефону — вони потрібні, щоб ми підтвердили та доставили ваше замовлення.",
                                )}
                            </p>
                            <div className="form-group">
                                <label htmlFor="complete-name">{t("Ім'я")}</label>
                                <input
                                    id="complete-name"
                                    type="text"
                                    value={editName}
                                    onChange={(e) => setEditName(e.target.value)}
                                    placeholder={t("Ваше ім'я")}
                                />
                            </div>
                            <div className="form-group">
                                <label htmlFor="complete-phone">{t("Телефон")}</label>
                                <input
                                    id="complete-phone"
                                    type="tel"
                                    value={editPhone}
                                    onChange={(e) => setEditPhone(e.target.value)}
                                    placeholder="+380 XX XXX XX XX"
                                    autoFocus
                                />
                            </div>
                        </div>
                        <div className="modal__footer">
                            <button
                                type="button"
                                className="btn-cancel"
                                onClick={() => setShowCompleteModal(false)}
                            >
                                {t("Пізніше")}
                            </button>
                            <button
                                type="button"
                                className="btn-primary"
                                onClick={handleCompleteProfile}
                                disabled={completeSaving}
                            >
                                {completeSaving ? t("Збереження...") : t("Зберегти")}
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Toast */}
            {toast && (
                <div className={`toast toast--${toast.type}`}>
                    {toast.type === "success" ? (
                        <svg
                            width="20"
                            height="20"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                        >
                            <path d="M22 11.08V12a10 10 0 1 1-5.93-9.14" />
                            <polyline points="22 4 12 14.01 9 11.01" />
                        </svg>
                    ) : (
                        <svg
                            width="20"
                            height="20"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                        >
                            <circle cx="12" cy="12" r="10" />
                            <line x1="15" y1="9" x2="9" y2="15" />
                            <line x1="9" y1="9" x2="15" y2="15" />
                        </svg>
                    )}
                    {t(toast.message)}
                </div>
            )}
        </main>
    );
}
