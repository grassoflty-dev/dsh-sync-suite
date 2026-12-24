package com.itwill.schedule;

import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.FileObserver;
import android.util.SizeF;
import android.view.View;
import android.widget.RemoteViews;

import java.io.File;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

public final class TodayWidgetProvider extends AppWidgetProvider
{
    private static FileObserver observer;

    @SuppressWarnings("deprecation")
    static void observe(Context context)
    {
        Context app = context.getApplicationContext();
        File directory = TodaySnapshot.directory(app);
        int mask = FileObserver.CLOSE_WRITE | FileObserver.MOVED_TO | FileObserver.MOVED_FROM | FileObserver.DELETE;

        if (observer != null || (!directory.isDirectory() && !directory.mkdirs()))
        {

            return;
        }
        observer = new FileObserver(directory.getAbsolutePath(), mask)
        {
            @Override
            public void onEvent(int event, String name)
            {
                if (TodaySnapshot.FILE_NAME.equals(name))
                {
                    refresh(app);
                }
            }
        };
        observer.startWatching();
    }

    private static void refresh(Context context)
    {
        AppWidgetManager manager = AppWidgetManager.getInstance(context);
        ComponentName provider = new ComponentName(context, TodayWidgetProvider.class);

        if (manager != null)
        {
            update(context, manager, manager.getAppWidgetIds(provider));
        }
    }

    @Override
    public void onReceive(Context context, Intent intent)
    {
        String action = intent.getAction();

        if (Intent.ACTION_DATE_CHANGED.equals(action) || Intent.ACTION_TIME_CHANGED.equals(action) ||
            Intent.ACTION_TIMEZONE_CHANGED.equals(action))
        {
            refresh(context);

            return;
        }
        super.onReceive(context, intent);
    }

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids)
    {
        update(context, manager, ids);
    }

    @Override
    public void onAppWidgetOptionsChanged(Context context, AppWidgetManager manager, int id, Bundle options)
    {
        update(context, manager, new int[] { id });
    }

    private static synchronized void update(Context context, AppWidgetManager manager, int[] ids)
    {
        LocalDate date = LocalDate.now();
        TodaySnapshot snapshot;

        if (ids.length == 0)
        {

            return;
        }
        snapshot = TodaySnapshot.read(context, date);
        for (int id : ids)
        {
            Bundle options = manager.getAppWidgetOptions(id);
            RemoteViews views = layouts(context, options, date, snapshot);

            manager.updateAppWidget(id, views);
        }
    }

    @SuppressWarnings("deprecation")
    private static RemoteViews layouts(Context context, Bundle options, LocalDate date, TodaySnapshot snapshot)
    {
        int narrow = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 160);
        int wide = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, narrow);
        int shortHeight = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 96);
        int tall = options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, shortHeight);

        if (Build.VERSION.SDK_INT >= 31)
        {
            ArrayList<SizeF> sizes = options.getParcelableArrayList(AppWidgetManager.OPTION_APPWIDGET_SIZES);

            if (sizes != null && !sizes.isEmpty() && sizes.size() <= 16)
            {
                Map<SizeF, RemoteViews> views = new LinkedHashMap<>();

                for (SizeF size : sizes)
                {
                    views.put(size, card(context, date, snapshot, size.getWidth(), size.getHeight()));
                }

                return new RemoteViews(views);
            }
        }

        return new RemoteViews(card(context, date, snapshot, wide, shortHeight),
            card(context, date, snapshot, narrow, tall));
    }

    private static RemoteViews card(Context context, LocalDate date, TodaySnapshot snapshot,
        float width, float height)
    {
        RemoteViews card = new RemoteViews(context.getPackageName(), R.layout.today_widget);
        float scale = context.getResources().getConfiguration().fontScale;
        int count = snapshot == null ? 0 : snapshot.rows.size();
        TodayWidgetSize size = new TodayWidgetSize(width, height, scale, count);
        String pattern = size.wide ? "M月d日  EEEE" : "M月d日";
        String heading = date.format(DateTimeFormatter.ofPattern(pattern, Locale.CHINA));
        String summary = context.getString(R.string.widget_refresh);

        card.setTextViewText(R.id.widget_date, heading);
        card.setOnClickPendingIntent(R.id.widget_card, TodayWidgetActivity.open(context, false));
        card.setOnClickPendingIntent(R.id.widget_create, TodayWidgetActivity.open(context, true));
        card.removeAllViews(R.id.widget_rows);
        card.setViewVisibility(R.id.widget_private, View.GONE);
        if (snapshot != null)
        {
            if (snapshot.total == 0)
            {
                summary = context.getString(R.string.widget_empty);
            }
            else if (snapshot.pending == 0)
            {
                summary = context.getString(R.string.widget_complete, snapshot.total);
            }
            else
            {
                summary = context.getString(size.wide ? R.string.widget_counts : R.string.widget_counts_short,
                    snapshot.pending, snapshot.total);
            }
            if (snapshot.titles)
            {
                for (int index = 0; index < size.lines; index++)
                {
                    RemoteViews row = new RemoteViews(context.getPackageName(), R.layout.today_widget_row);

                    row.setTextViewText(R.id.widget_title, snapshot.rows.get(index));
                    if (size.shown > size.lines)
                    {
                        int second = index + size.lines;
                        String text = second < size.shown ? "•  " + snapshot.rows.get(second) : "";

                        row.setViewVisibility(R.id.widget_second, View.VISIBLE);
                        row.setTextViewText(R.id.widget_second, text);
                    }
                    card.addView(R.id.widget_rows, row);
                }
            }
            if (!snapshot.titles && snapshot.pending > 0 && height >= 112 * Math.max(1f, scale))
            {
                card.setViewVisibility(R.id.widget_private, View.VISIBLE);
            }
        }
        card.setTextViewText(R.id.widget_summary, summary);

        return card;
    }
}
