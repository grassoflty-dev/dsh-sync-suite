package com.itwill.schedule;

import android.content.Context;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.TimeUnit;

final class TodaySnapshot
{
    static final String FILE_NAME = "today-widget.json";
    static final int MAX_ROWS = 6;
    private static final int MAX_BYTES = 128 * 1024;
    final List<String> rows = new ArrayList<>();
    final int total;
    final int pending;
    final boolean titles;

    private TodaySnapshot(int total, int pending, boolean titles)
    {
        this.total = total;
        this.pending = pending;
        this.titles = titles;
    }

    // ArkUI-X 在 Android 私有文件目录下再建 files 目录，对应 ArkTS 的 context.filesDir。
    static File directory(Context context)
    {

        return new File(context.getFilesDir(), "files");
    }

    static TodaySnapshot read(Context context, LocalDate date)
    {
        File file = new File(directory(context), FILE_NAME);
        long size = file.length();

        if (size <= 0 || size > MAX_BYTES)
        {

            return null;
        }
        try (FileInputStream stream = new FileInputStream(file))
        {
            byte[] bytes = new byte[(int) size];
            int offset = 0;

            while (offset < bytes.length)
            {
                int count = stream.read(bytes, offset, bytes.length - offset);

                if (count <= 0)
                {

                    return null;
                }
                offset += count;
            }
            if (stream.read() != -1)
            {

                return null;
            }

            return parse(new String(bytes, StandardCharsets.UTF_8), date.toString(), System.currentTimeMillis());
        }
        catch (IOException | JSONException | RuntimeException ignored)
        {

            return null;
        }
    }

    static TodaySnapshot parse(String text, String date, long now) throws JSONException
    {
        JSONObject root = new JSONObject(text);
        long generated = root.getLong("generatedAt");
        JSONArray days = root.getJSONArray("days");
        boolean titles = Boolean.TRUE.equals(root.opt("titles"));

        if (!Integer.valueOf(1).equals(root.opt("version")) || !(root.opt("titles") instanceof Boolean) ||
            !(root.opt("spaceId") instanceof String) || !root.getString("spaceId").matches("[0-9a-f]{32}") ||
            generated < now - TimeUnit.DAYS.toMillis(32) || generated > now + TimeUnit.MINUTES.toMillis(5) ||
            days.length() > 32)
        {

            return null;
        }
        for (int index = 0; index < days.length(); index++)
        {
            JSONObject day = days.getJSONObject(index);

            if (date.equals(day.opt("date")))
            {

                return fromDay(day, titles);
            }
        }

        return null;
    }

    private static TodaySnapshot fromDay(JSONObject day, boolean titles) throws JSONException
    {
        int total = day.getInt("total");
        int pending = day.getInt("pending");
        TodaySnapshot result = new TodaySnapshot(total, pending, titles);

        if (!Integer.valueOf(total).equals(day.opt("total")) || !Integer.valueOf(pending).equals(day.opt("pending")) ||
            total < 0 || pending < 0 || pending > total)
        {

            return null;
        }
        if (titles && pending > 0)
        {
            JSONArray rows = day.getJSONArray("rows");
            int limit = Math.min(Math.min(rows.length(), MAX_ROWS), pending);

            for (int index = 0; index < limit; index++)
            {
                Object item = rows.get(index);

                if (item instanceof String)
                {
                    String title = ((String) item).replaceAll("[\\p{Cntrl}\\u2028-\\u202e\\u2066-\\u2069]", " ").trim();
                    int end = Math.min(48, title.length());

                    if (end > 0 && Character.isHighSurrogate(title.charAt(end - 1)))
                    {
                        end--;
                    }
                    if (end > 0)
                    {
                        result.rows.add(title.substring(0, end));
                    }
                }
            }
        }

        return result;
    }
}
