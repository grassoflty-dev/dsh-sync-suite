package com.itwill.schedule;

import android.app.Activity;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;

public final class TodayWidgetActivity extends Activity
{
    private static final String TODAY = "com.itwill.schedule.widget.TODAY";
    private static final String CREATE = "com.itwill.schedule.widget.CREATE";

    static PendingIntent open(Context context, boolean create)
    {
        Intent intent = new Intent(context, TodayWidgetActivity.class).setAction(create ? CREATE : TODAY);

        return PendingIntent.getActivity(context, create ? 1 : 0, intent, PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    protected void onCreate(Bundle state)
    {
        String action = getIntent().getAction();

        super.onCreate(state);
        if (state == null && (TODAY.equals(action) || CREATE.equals(action)))
        {
            Intent entry = new Intent(this, EntryEntryAbilityActivity.class);

            publish(CREATE.equals(action) ? "new" : "today");
            entry.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP |
                Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(entry);
        }
        finish();
    }

    // 只发布本次点击的导航意图，日程内容由用户在应用内填写和保存。
    private void publish(String action)
    {
        File directory = TodaySnapshot.directory(this);
        File target = new File(directory, "today-widget-action.json");
        File temporary = new File(directory, "today-widget-action.json.tmp");
        String json = "{\"action\":\"" + action + "\",\"at\":" + System.currentTimeMillis() + "}";

        try
        {
            Files.createDirectories(directory.toPath());
            Files.write(temporary.toPath(), json.getBytes(StandardCharsets.UTF_8));
            Files.move(temporary.toPath(), target.toPath(),
                StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        }
        catch (IOException ignored)
        {
            temporary.delete();
            target.delete();
        }
    }
}
