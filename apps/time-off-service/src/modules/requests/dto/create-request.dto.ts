import { IsString, IsDateString, IsNumber, IsPositive, IsUUID, registerDecorator, ValidationOptions, ValidationArguments } from 'class-validator';

function IsEndAfterStart(startField: string, validationOptions?: ValidationOptions) {
  return function (object: any, propertyName: string) {
    registerDecorator({
      name: 'isEndAfterStart',
      target: object.constructor,
      propertyName,
      constraints: [startField],
      options: validationOptions,
      validator: {
        validate(value: any, args: ValidationArguments) {
          const [startProp] = args.constraints;
          const start = (args.object as any)[startProp];
          if (!start || !value) return true;
          return new Date(value).getTime() >= new Date(start).getTime();
        },
        defaultMessage(args: ValidationArguments) {
          const [startProp] = args.constraints;
          return `${args.property} must be on or after ${startProp}`;
        },
      },
    });
  };
}

export class CreateRequestDto {
  @IsUUID()
  locationId: string;

  @IsDateString()
  startDate: string;

  @IsDateString()
  @IsEndAfterStart('startDate')
  endDate: string;

  @IsNumber()
  @IsPositive()
  daysRequested: number;
}
