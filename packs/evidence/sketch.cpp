volatile int sink;
struct A { A(); ~A(); };
static A a;
A::A() { sink = 1; }
A::~A() { sink = 2; }
void setup() { sink = 3; }
void loop() {}
