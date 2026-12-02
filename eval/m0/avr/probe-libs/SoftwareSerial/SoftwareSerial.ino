#include <SoftwareSerial.h>
SoftwareSerial probe(2, 3);
void setup() { probe.begin(9600); }
void loop() {}
