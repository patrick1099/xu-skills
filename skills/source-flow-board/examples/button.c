#define CHECK(condition) do { if (!(condition)) return __LINE__; } while (0)
#include <stdbool.h>

enum notice {
    NOTICE_NONE,
    NOTICE_TAP,
    NOTICE_HOLD
};

enum delivery {
    DELIVERY_SENT,
    DELIVERY_BUSY
};

struct notice_queue {
    bool writable;
    enum notice latest;
    unsigned posted;
};

struct button {
    bool sample_pending;
    bool pressed;
    unsigned changed_at;
    unsigned pressed_at;
    unsigned completed;
    unsigned missed;
};

static bool enqueue(struct notice_queue *queue, enum notice notice)
{
    if (!queue->writable) {
        return false;
    }
    queue->latest = notice;
    queue->posted++;
    return true;
}

static enum delivery emit_notice(struct notice_queue *queue, enum notice notice)
{
    if (!enqueue(queue, notice)) {
        return DELIVERY_BUSY;
    }
    return DELIVERY_SENT;
}

static enum delivery on_tap(struct notice_queue *queue)
{
    return emit_notice(queue, NOTICE_TAP);
}

static enum delivery on_hold(struct notice_queue *queue)
{
    return emit_notice(queue, NOTICE_HOLD);
}

static void finish_press(struct button *button, struct notice_queue *queue, unsigned held)
{
    enum delivery result;
    if (held >= 500) {
        result = on_hold(queue);
    } else {
        result = on_tap(queue);
    }

    if (result == DELIVERY_BUSY) {
        button->missed++;
    }
    button->completed++;
}

void gpio_changed(struct button *button, unsigned now)
{
    button->changed_at = now;
    button->sample_pending = true;
}

void button_tick(struct button *button, struct notice_queue *queue,
                 bool pin_pressed, unsigned now)
{
    if (!button->sample_pending) {
        return;
    }
    if (now - button->changed_at < 20) {
        return;
    }
    button->sample_pending = false;

    if (pin_pressed && !button->pressed) {
        button->pressed_at = now;
        button->pressed = true;
    } else if (!pin_pressed && button->pressed) {
        finish_press(button, queue, now - button->pressed_at);
        button->pressed = false;
        button->pressed_at = 0;
    }
}

int main(void)
{
    struct button button = {0};
    struct notice_queue queue = {.writable = true};

    gpio_changed(&button, 0);
    CHECK(button.sample_pending && !button.pressed);
    button_tick(&button, &queue, true, 10);
    CHECK(button.sample_pending && !button.pressed);
    button_tick(&button, &queue, true, 20);
    CHECK(button.pressed && !button.sample_pending);

    gpio_changed(&button, 100);
    button_tick(&button, &queue, false, 120);
    CHECK(queue.latest == NOTICE_TAP && queue.posted == 1);
    CHECK(button.completed == 1 && !button.pressed && button.pressed_at == 0);

    gpio_changed(&button, 200);
    button_tick(&button, &queue, true, 220);
    gpio_changed(&button, 720);
    button_tick(&button, &queue, false, 740);
    CHECK(queue.latest == NOTICE_HOLD && queue.posted == 2);
    CHECK(button.completed == 2 && !button.pressed && button.pressed_at == 0);

    queue.writable = false;
    gpio_changed(&button, 900);
    button_tick(&button, &queue, true, 920);
    gpio_changed(&button, 1000);
    button_tick(&button, &queue, false, 1020);
    CHECK(queue.posted == 2 && button.missed == 1);
    CHECK(button.completed == 3 && !button.pressed && button.pressed_at == 0);
}
