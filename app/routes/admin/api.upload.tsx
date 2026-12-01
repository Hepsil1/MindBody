import type { ActionFunctionArgs } from "react-router";
import { requireAdmin } from "../../utils/admin-guard.server";
import { uploadFile } from "../../utils/upload.server";

/**
 * Photo upload for the product form. A resource route used with plain fetch()
 * (not a form fetcher) so a dropped connection or a 502 during a deploy shows
 * a message next to the photo instead of replacing the whole form with an
 * error page. Always answers JSON.
 */
export async function action({ request }: ActionFunctionArgs) {
    const denied = await requireAdmin(request);
    if (denied) {
        // requireAdmin redirects to the login page; fetch() would follow it and
        // hand back HTML, so say it plainly.
        return Response.json(
            { error: "Сесію завершено. Увійдіть в адмінку знову й повторіть." },
            { status: 401 },
        );
    }
    try {
        const formData = await request.formData();
        const file = formData.get("file");
        if (!file) return Response.json({ error: "Файл не обрано" }, { status: 400 });
        const imageUrl = await uploadFile(file);
        if (!imageUrl) {
            return Response.json(
                { error: "Не вдалося обробити фото. Підійдуть JPG, PNG, WebP (до 15 МБ)." },
                { status: 422 },
            );
        }
        return Response.json({ imageUrl });
    } catch (e) {
        console.error("Upload failed:", e);
        return Response.json({ error: "Помилка сервера при обробці фото" }, { status: 500 });
    }
}
