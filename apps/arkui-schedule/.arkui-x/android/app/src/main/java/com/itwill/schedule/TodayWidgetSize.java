package com.itwill.schedule;

final class TodayWidgetSize
{
    final boolean wide;
    final int lines;
    final int shown;

    TodayWidgetSize(float width, float height, float fontScale, int count)
    {
        float scale = Math.max(1f, fontScale);
        int capacity = Math.max(0, (int) ((height - 20 - 64 * scale) / (28 * scale)));
        boolean columns = width >= 328 * scale && count > capacity;

        wide = width >= 238 * scale;
        shown = Math.min(count, capacity * (columns ? 2 : 1));
        lines = columns ? (shown + 1) / 2 : shown;
    }
}
